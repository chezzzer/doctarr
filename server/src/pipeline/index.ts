import { chmod, chown, mkdir, rename, rm, rmdir, stat, statfs } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import type { Db } from "../db/index.ts"
import { ffmpeg, run } from "../exec.ts"
import { probe, type Probe } from "../probe/ffprobe.ts"
import { quietFor } from "../settled.ts"
import { flagArgs, mismatch, rewriteArgs, type FixPlan, type FlagsPlan, type RewritePlan } from "./plan.ts"
import { verifyRewrite, type Check } from "./verify.ts"

export type Step = "preflight" | "built" | "verified" | "recycling" | "recycled" | "swapped" | "editing" | "done"

export type FixProgress = { phase: "building" | "verifying" | "swapping"; fraction: number; bytesPerSecond?: number }

export type FixOptions = {
  settleMs: number
  allowHardlinks: boolean
  threads: number
  memoryLimitMb?: number
  signal?: AbortSignal
  onStep?: (step: Step, tmp?: string) => unknown
  onProgress?: (progress: FixProgress) => void
}

export type FixJob = { id: number; root: string; path: string; plan: FixPlan }

export type FixResult = {
  ok: boolean
  error?: string
  checks: Check[]
  log: string[]
  command?: string
  before?: Probe
  after?: Probe
  recyclePath?: string
}

type Preflight = {
  kind: FixPlan["kind"]
  path: string
  size: number
  mtimeMs: number
  tmp?: string
  recyclePath?: string
  flags?: FlagsPlan["tracks"]
}

const tmpName = ".doctarr-tmp"
const binName = ".doctarr-recycle"
const finished = ["done", "failed", "restored", "purged"]

const exists = (path: string) => stat(path).then(() => true, () => false)
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`

function write(db: Db, jobId: number, step: string, data?: unknown) {
  db.run("insert into journal (job_id, step, data, at) values (?, ?, ?, ?)", [
    jobId,
    step,
    data === undefined ? null : JSON.stringify(data),
    Date.now(),
  ])
}

function read<T>(db: Db, jobId: number, step: string) {
  const row = db
    .query<{ data: string | null }, [number, string]>("select data from journal where job_id = ? and step = ? order by id desc limit 1")
    .get(jobId, step)
  return row ? (JSON.parse(row.data ?? "null") as T) : undefined
}

function lastStep(db: Db, jobId: number) {
  return db.query<{ step: string }, [number]>("select step from journal where job_id = ? order by id desc limit 1").get(jobId)?.step
}

// Removes the directory and its empty parents, stopping at (and including) `top`.
async function prune(dir: string, top: string) {
  while (dir.startsWith(top)) {
    if (!(await rmdir(dir).then(() => true, () => false))) return
    if (dir === top) return
    dir = dirname(dir)
  }
}

async function dropPartial(tmp: string | undefined) {
  if (!tmp) return
  await rm(tmp, { force: true })
  await rm(`${tmp.slice(0, -".partial".length)}.replaced`, { force: true })
  await prune(dirname(tmp), dirname(tmp))
}

async function recyclePathFor(job: FixJob) {
  const date = new Date().toISOString().slice(0, 10)
  const inside = relative(job.root, job.path)
  const first = join(job.root, binName, date, inside)
  return (await exists(first)) ? join(job.root, binName, `${date}-job${job.id}`, inside) : first
}

async function checkFile(job: FixJob, options: FixOptions) {
  const info = await stat(job.path)
  if (!info.isFile()) throw new Error("Not a regular file")
  if (quietFor(info) < options.settleMs) {
    throw new Error("The file is not settled yet: it changed too recently and may still be downloading")
  }
  if (info.nlink > 1 && !options.allowHardlinks) {
    throw new Error("The file is hardlinked (usually a torrent seed). Fixing it would break the link, so it was skipped")
  }
  const uid = process.getuid?.() ?? 0
  if (uid !== 0 && info.uid !== uid) {
    throw new Error(`The file belongs to user ${info.uid} but Doctarr runs as ${uid}, so its owner could not be kept. Set PUID and PGID to the owner of your media`)
  }
  if (uid !== 0 && ![process.getgid?.(), ...(process.getgroups?.() ?? [])].includes(info.gid)) {
    throw new Error(`The file belongs to group ${info.gid}, which Doctarr is not in, so its group could not be kept. Set PGID to the group of your media`)
  }
  const original = await probe(job.path)
  const problem = mismatch(job.plan, original)
  if (problem) throw new Error(problem)
  return { info, original }
}

async function rewrite(db: Db, job: FixJob, plan: RewritePlan, options: FixOptions, result: FixResult) {
  const step = async (name: Step, data?: unknown) => {
    write(db, job.id, name, data)
    await options.onStep?.(name, tmp)
  }
  const { info, original } = await checkFile(job, options)
  result.before = original

  const dir = dirname(job.path)
  const tmp = join(dir, tmpName, `${basename(job.path)}.partial`)
  const space = await statfs(dir)
  const free = Number(space.bavail) * Number(space.bsize)
  if (free < info.size * 1.1) {
    throw new Error(`Not enough free space: the fix needs ${gb(info.size * 1.1)} and ${gb(free)} is free`)
  }
  if ((await stat(job.root)).dev !== info.dev) {
    throw new Error("The file is on a different filesystem from its root folder, so it cannot be swapped safely")
  }
  const recyclePath = await recyclePathFor(job)

  await step("preflight", { kind: "rewrite", path: job.path, size: info.size, mtimeMs: info.mtimeMs, tmp, recyclePath } satisfies Preflight)

  let recycled = false
  try {
    // Both folders are made up front, so a library that can't be written to fails now rather than after the build.
    await mkdir(dirname(tmp), { recursive: true })
    await mkdir(dirname(recyclePath), { recursive: true })
    await rm(tmp, { force: true })
    const started = Date.now()
    // Progress goes by bytes written. The time ffmpeg reports stalls on a sparse stream, such as subtitles with long gaps.
    const added = plan.streams.reduce((sum, stream) => sum + (stream.encode ? (Number.parseFloat(stream.encode.bitrate) * 1000 * original.duration) / 8 : 0), 0)
    const expected = info.size + added
    const built = await ffmpeg(rewriteArgs(plan, job.path, tmp, options.threads), {
      background: true,
      memoryLimitMb: options.memoryLimitMb,
      signal: options.signal,
      onProgress: (p) =>
        options.onProgress?.({
          phase: "building",
          fraction: Math.min(1, p.bytes / expected) * 0.4,
          bytesPerSecond: p.bytes / Math.max(1, (Date.now() - started) / 1000),
        }),
    })
    result.command = built.command
    result.log.push(`$ ${built.command}`, ...built.errors)
    if (built.stopped === "cancelled") throw new Error("Cancelled")
    if (built.stopped === "memory") {
      throw new Error(`ffmpeg used more than ${options.memoryLimitMb} MB of memory and was stopped`)
    }
    if (built.code !== 0) throw new Error(`ffmpeg exited with code ${built.code}`)
    await step("built")

    const verified = await verifyRewrite(original, job.path, tmp, plan, {
      signal: options.signal,
      onProgress: (fraction) => options.onProgress?.({ phase: "verifying", fraction: 0.4 + fraction * 0.55 }),
    })
    result.checks = verified.checks
    const failedCheck = verified.checks.find((c) => !c.ok)
    if (failedCheck) throw new Error(`The new file failed a check and was thrown away: ${failedCheck.detail}`)

    await chmod(tmp, info.mode & 0o7777)
    await chown(tmp, info.uid, info.gid)
    await step("verified")

    const now = await stat(job.path)
    const unchanged = now.size === info.size && now.mtimeMs === info.mtimeMs && now.ino === info.ino
    result.checks.push({ id: "unchanged", label: "The original did not change while the fix ran", ok: unchanged })
    if (!unchanged) throw new Error("The original changed while the fix was running, so nothing was swapped")

    options.onProgress?.({ phase: "swapping", fraction: 0.97 })
    await mkdir(dirname(recyclePath), { recursive: true })
    await step("recycling")
    await rename(job.path, recyclePath)
    recycled = true
    await step("recycled")
    await rename(tmp, job.path)
    await step("swapped")

    const after = await probe(job.path).catch(() => undefined)
    const readable = after?.streams.length === plan.streams.length
    result.checks.push({ id: "inplace", label: "The file in the library reads correctly after the swap", ok: readable })
    if (!readable) {
      await rename(job.path, tmp)
      throw new Error("The swapped file could not be read back, so the original was restored")
    }
    result.after = after
    result.recyclePath = recyclePath
    await dropPartial(tmp)
    const final = await stat(job.path)
    await step("done", { size: final.size, mtimeMs: final.mtimeMs })
  } catch (error) {
    if (recycled) await rename(recyclePath, job.path)
    await dropPartial(tmp)
    await prune(dirname(recyclePath), join(job.root, binName))
    throw error
  }
}

async function setFlags(tracks: FlagsPlan["tracks"], original: Probe, path: string, log: string[]) {
  const args = flagArgs(tracks, original, path)
  const edited = await run(["mkvpropedit", ...args])
  log.push(`$ mkvpropedit ${args.join(" ")}`, edited.stdout.trim(), edited.stderr.trim())
  // mkvpropedit exits 1 for warnings and 2 for errors
  if (edited.code > 1) throw new Error(`mkvpropedit exited with code ${edited.code}`)
}

async function editFlags(db: Db, job: FixJob, plan: FlagsPlan, options: FixOptions, result: FixResult) {
  const step = async (name: Step, data?: unknown) => {
    write(db, job.id, name, data)
    await options.onStep?.(name)
  }
  const { info, original } = await checkFile(job, options)
  result.before = original
  const flags = plan.tracks.map(({ source }) => {
    const { default: isDefault, forced } = original.streams[source]!
    return { source, default: isDefault, forced }
  })

  await step("preflight", { kind: "flags", path: job.path, size: info.size, mtimeMs: info.mtimeMs, flags } satisfies Preflight)
  await step("editing")
  await setFlags(plan.tracks, original, job.path, result.log)
  result.command = result.log[0]?.slice(2)

  const after = await probe(job.path)
  const same =
    after.streams.length === original.streams.length &&
    after.streams.every((s, i) => s.codec === original.streams[i]!.codec) &&
    Math.abs(after.duration - original.duration) <= 0.5
  const applied = plan.tracks.every((t) => after.streams[t.source]?.default === t.default && after.streams[t.source]?.forced === t.forced)
  result.checks = [
    { id: "inplace", label: "The file still reads correctly, with the same tracks and running time", ok: same },
    { id: "flags", label: "The track flags are set as planned", ok: applied },
  ]
  if (!same || !applied) {
    await setFlags(flags, original, job.path, result.log).catch(() => {})
    throw new Error("The flag edit did not check out, so the flags were put back")
  }
  result.after = after
  const final = await stat(job.path)
  await step("done", { size: final.size, mtimeMs: final.mtimeMs })
}

// Runs one fix. Whatever happens, the file at job.path is either the untouched original or a verified replacement.
export async function runFix(db: Db, job: FixJob, options: FixOptions): Promise<FixResult> {
  const result: FixResult = { ok: false, checks: [], log: [] }
  try {
    if (job.plan.kind === "rewrite") await rewrite(db, job, job.plan, options, result)
    else await editFlags(db, job, job.plan, options, result)
    result.ok = true
  } catch (error) {
    result.error = message(error)
    result.log.push(result.error)
    write(db, job.id, "failed", { error: result.error })
  }
  return result
}

async function completed(db: Db, jobId: number) {
  const preflight = read<Preflight>(db, jobId, "preflight")
  const done = read<{ size: number; mtimeMs: number }>(db, jobId, "done")
  if (!preflight || !done || lastStep(db, jobId) !== "done") throw new Error("This fix can no longer be undone")
  const current = await stat(preflight.path).catch(() => undefined)
  return { preflight, done, current }
}

// Puts the original back: the recycled file for a rewrite, the old flags for a flag edit.
export async function restore(db: Db, jobId: number) {
  const { preflight, done, current } = await completed(db, jobId)
  const changed = current && (current.size !== done.size || current.mtimeMs !== done.mtimeMs)
  if (changed) throw new Error("The file has changed since it was fixed, so the original was not put back over it")

  if (preflight.kind === "flags") {
    if (!current) throw new Error("The file is no longer there")
    await setFlags(preflight.flags!, await probe(preflight.path), preflight.path, [])
    write(db, jobId, "restored")
    return
  }
  const { path, tmp, recyclePath } = preflight as Required<Preflight>
  if (!(await exists(recyclePath))) throw new Error("The original is no longer in the Recycling Bin")
  write(db, jobId, "restoring")
  if (current) {
    await mkdir(dirname(tmp), { recursive: true })
    await rename(path, `${tmp.slice(0, -".partial".length)}.replaced`)
  }
  await rename(recyclePath, path)
  await dropPartial(tmp)
  await prune(dirname(recyclePath), recyclePath.slice(0, recyclePath.indexOf(binName) + binName.length))
  write(db, jobId, "restored")
}

// Deletes the kept original for good. Used when a fix is confirmed good or its retention runs out.
export async function discardOriginal(db: Db, jobId: number) {
  const { preflight } = await completed(db, jobId)
  if (preflight.kind === "rewrite") {
    const recyclePath = preflight.recyclePath!
    await rm(recyclePath, { force: true })
    await prune(dirname(recyclePath), recyclePath.slice(0, recyclePath.indexOf(binName) + binName.length))
  }
  write(db, jobId, "purged")
}

// Where the journal says a job ended up. Used at startup to bring the jobs table back in line with it.
export function journalEnd(db: Db, jobId: number) {
  const step = lastStep(db, jobId)
  return {
    step,
    recyclePath: read<Preflight>(db, jobId, "preflight")?.recyclePath,
    error: step === "failed" ? read<{ error: string }>(db, jobId, "failed")?.error : undefined,
  }
}

export type Repaired = { jobId: number; outcome: "failed" | "completed" | "restored"; message: string }

// Finishes or undoes whatever a crash left half done. Run once at startup, before any job starts.
export async function repair(db: Db): Promise<Repaired[]> {
  const open = db
    .query<{ job_id: number; step: string }, []>(
      `select job_id, step from journal j where id = (select max(id) from journal where job_id = j.job_id)
       and step not in (${finished.map((s) => `'${s}'`).join(", ")}) order by job_id`,
    )
    .all()
  const repaired: Repaired[] = []

  for (const { job_id: jobId, step } of open) {
    const preflight = read<Preflight>(db, jobId, "preflight")!
    const { path, tmp, recyclePath } = preflight
    const finish = async () => {
      const final = await stat(path)
      write(db, jobId, "done", { size: final.size, mtimeMs: final.mtimeMs })
    }
    let outcome: Repaired["outcome"] = "failed"
    let note = "Doctarr stopped while this fix was running. The original was not touched."

    if (step === "restoring") {
      if (!(await exists(path)) && (await exists(recyclePath!))) await rename(recyclePath!, path)
      await dropPartial(tmp)
      write(db, jobId, "restored")
      repaired.push({ jobId, outcome: "restored", message: "Doctarr stopped during a restore. The original is back in place." })
      continue
    }
    if (step === "editing") {
      note = "Doctarr stopped during an in-place flag edit. The file will be checked again on the next scan."
    } else if (step === "swapped") {
      await finish()
      outcome = "completed"
      note = "Doctarr stopped right after the swap. The fixed file is in place and the original is in the Recycling Bin."
    } else if (step === "recycling" || step === "recycled") {
      const inPlace = await exists(path)
      const inBin = await exists(recyclePath!)
      if (!inPlace && inBin) {
        await rename(recyclePath!, path)
        note = "Doctarr stopped in the middle of the swap. The original was put back."
      } else if (inPlace && inBin && step === "recycled" && !(await exists(tmp!))) {
        await finish()
        outcome = "completed"
        note = "Doctarr stopped right after the swap. The fixed file is in place and the original is in the Recycling Bin."
      }
    }
    if (outcome === "failed") {
      await dropPartial(tmp)
      if (recyclePath) await prune(dirname(recyclePath), recyclePath.slice(0, recyclePath.indexOf(binName) + binName.length))
      write(db, jobId, "failed", { error: note })
    } else {
      await dropPartial(tmp)
    }
    repaired.push({ jobId, outcome, message: note })
  }
  return repaired
}
