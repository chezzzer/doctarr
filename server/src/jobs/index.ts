import { basename } from "node:path"
import PQueue from "p-queue"
import { rootById, setting, type Db, type JobRow } from "../db/index.ts"
import type { Bus } from "../events/index.ts"
import { discardOriginal, journalEnd, repair, restore as putBack, runFix, type FixResult } from "../pipeline/index.ts"
import type { FixPlan } from "../pipeline/plan.ts"
import type { Scanner } from "../scanner/index.ts"
import type { FixResponse, Job } from "../api/types.ts"

// A request the app turns down for a reason worth showing to the person who asked.
export class Refused extends Error {}

type Deps = {
  db: Db
  bus: Bus
  scanner: Scanner
  options: { settleMs: number; threads: number; memoryLimitMb: number }
  log: { info(message: string): void; error(message: unknown): void }
}

type Live = Pick<Job, "phase" | "progress" | "bytesPerSecond" | "eta">

const day = 86_400_000
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const blockedReasons = {
  hardlinked: "This file is hardlinked, usually because a torrent client is still seeding it. Fixing it would break the link.",
}

// The latest fix for a file, when it failed and the file has not changed since. Such a file is only fixed again when asked for by name.
// A changed file is read again, so the time of that reading is the test. The file's own date can't be, since downloaders set it to anything.
export const failedFix = `(select j.id from jobs j where j.path = f.path and j.status = 'failed' and j.finished_at >= f.scanned_at
  and j.id = (select max(id) from jobs where path = f.path))`

const fixableWhen = (mode: string) => `i.status = 'open' and i.fixable = 1 and i.blocked is null and ${mode}
  and not exists (select 1 from jobs j where j.path = f.path and j.status in ('queued', 'running'))
  and ${failedFix} is null`

// Issues a fix could be started for right now.
export const fixableNow = fixableWhen("r.mode != 'report'")

// Issues with a fix that only their root folder's report mode holds back.
export const heldByMode = fixableWhen("r.mode = 'report'")

export function createJobs({ db, bus, scanner, options, log }: Deps) {
  // One fix at a time. The jobs table is the lasting record, so whatever is still queued there is put back here at startup.
  const queue = new PQueue({ concurrency: 1 })
  let current: { id: number; path: string; abort: AbortController; live: Live } | undefined
  let stopped = false
  const restoring = new Set<string>()

  const jobById = (id: number) => db.query<JobRow, [number]>("select * from jobs where id = ?").get(id) ?? undefined
  const waiting = (path: string) => !!db.query("select 1 from jobs where path = ? and status in ('queued', 'running')").get(path)
  const busy = (path: string) => current?.path === path || restoring.has(path)

  // Fixes run one at a time, so the measured pace of the last few is a fair guess for the next.
  function pace() {
    const row = db
      .query<{ bytes: number | null; ms: number | null }, []>(
        `select sum(size) as bytes, sum(finished_at - started_at) as ms from
         (select size, finished_at, started_at from jobs where status = 'done' and kind = 'rewrite' order by id desc limit 10)`,
      )
      .get()
    return row?.bytes && row.ms ? { bytesPerSecond: (row.bytes / row.ms) * 1000, measured: true } : { bytesPerSecond: 25e6, measured: false }
  }

  function estimate(size: number, kind: string) {
    if (kind === "flags") return { seconds: 5, measured: true }
    const { bytesPerSecond, measured } = pace()
    return { seconds: Math.max(2, Math.ceil(size / bytesPerSecond)), measured }
  }

  // `origin` says who started it: nobody's name for a fix someone asked for, 'trial' or 'auto' for one from an automatic folder.
  function fix(issueId: number, origin?: "trial" | "auto") {
    const issue = db
      .query<{ rule: string; title: string; data: string; fixable: number; blocked: keyof typeof blockedReasons | null; status: string; file_id: number; path: string; size: number; root_id: number }, [number]>(
        "select i.*, f.path, f.size, f.root_id from issues i join files f on f.id = i.file_id where i.id = ?",
      )
      .get(issueId)
    if (!issue) throw new Refused("That issue is no longer there")
    const root = rootById(db, issue.root_id)!
    if (root.mode === "report") throw new Refused(`${root.name} is in report mode, so nothing in it is changed`)
    if (!issue.fixable) throw new Refused("This issue has no automatic fix")
    if (issue.blocked) throw new Refused(blockedReasons[issue.blocked])
    if (waiting(issue.path)) throw new Refused("A fix for this file is already queued")

    const proposal = JSON.parse(issue.data) as { plan: FixPlan; summary: string }
    const { lastInsertRowid } = db.run(
      `insert into jobs (root_id, file_id, issue_id, path, rule, title, summary, kind, plan, status, size, origin, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
      [root.id, issue.file_id, issueId, issue.path, issue.rule, issue.title, proposal.summary, proposal.plan.kind, JSON.stringify(proposal.plan), issue.size, origin ?? null, Date.now()],
    )
    const id = Number(lastInsertRowid)
    bus.emit("job.updated", { id, status: "queued", name: basename(issue.path) })
    bus.emit("issue.changed", { id: issueId, rootFolderId: root.id })
    enqueue(id)
    return id
  }

  function fixMany(ids: number[]): FixResponse {
    const response: FixResponse = { queued: [], skipped: [] }
    for (const id of ids) {
      try {
        response.queued.push(fix(id))
      } catch (error) {
        response.skipped.push({ id, reason: message(error) })
      }
    }
    return response
  }

  function fixAll() {
    const ids = db
      .query<{ id: number }, []>(
        `select i.id from issues i join files f on f.id = i.file_id join root_folders r on r.id = f.root_id where ${fixableNow} order by f.size`,
      )
      .all()
    return fixMany(ids.map((row) => row.id))
  }

  function enqueue(id: number) {
    queue
      .add(async () => {
        const job = jobById(id)
        // A queued fix that was cancelled in the meantime is simply skipped when its turn comes.
        if (job?.status !== "queued" || stopped) return
        await run(job).catch((error) => {
          log.error(error)
          db.run("update jobs set status = 'failed', phase = null, error = ?, finished_at = ? where id = ?", [message(error), Date.now(), id])
          bus.emit("job.updated", { id, status: "failed", name: basename(job.path) })
        })
        current = undefined
      })
      .catch((error) => error?.name === "AbortError" || log.error(error))
  }

  async function run(job: JobRow) {
    const abort = new AbortController()
    const started = Date.now()
    const live: Live = { progress: 0 }
    current = { id: job.id, path: job.path, abort, live }
    db.run("update jobs set status = 'running', started_at = ?, finished_at = null, progress = 0, phase = null, error = null where id = ?", [started, job.id])
    bus.emit("job.updated", { id: job.id, status: "running", name: basename(job.path) })

    const root = job.root_id ? rootById(db, job.root_id) : undefined
    let saved = 0
    const result: FixResult = !root
      ? { ok: false, error: "Its root folder was removed", checks: [], log: [] }
      : await runFix(
          db,
          { id: job.id, root: root.path, path: job.path, plan: JSON.parse(job.plan) },
          {
            ...options,
            allowHardlinks: setting(db, "allowHardlinks", false),
            signal: abort.signal,
            onStep(step) {
              if (step === "verified") bus.emit("job.verified", { id: job.id })
              if (step === "swapped") bus.emit("job.swapped", { id: job.id })
            },
            onProgress(progress) {
              const elapsed = (Date.now() - started) / 1000
              live.phase = progress.phase
              live.progress = progress.fraction
              live.bytesPerSecond = progress.bytesPerSecond
              live.eta = progress.fraction > 0.02 ? Math.round((elapsed / progress.fraction) * (1 - progress.fraction)) : undefined
              bus.emit("job.progress", { id: job.id, phase: progress.phase, ...live })
              if (Date.now() - saved < 1000) return
              saved = Date.now()
              db.run("update jobs set phase = ?, progress = ? where id = ?", [progress.phase, progress.fraction, job.id])
            },
          },
        )

    // A fix cut short by a shutdown goes back in the queue. One that was cancelled or failed does not.
    const status = result.ok ? "done" : stopped ? "queued" : abort.signal.aborted ? "cancelled" : "failed"
    db.run(
      `update jobs set status = ?, phase = null, progress = ?, command = ?, log = ?, checks = ?, before = ?, after = ?, error = ?,
       recycle_path = ?, original = ?, finished_at = ? where id = ?`,
      [
        status,
        result.ok ? 1 : 0,
        result.command ?? null,
        JSON.stringify(result.log),
        JSON.stringify(result.checks),
        result.before ? JSON.stringify(result.before) : null,
        result.after ? JSON.stringify(result.after) : null,
        status === "failed" ? (result.error ?? "Unknown error") : null,
        result.recyclePath ?? null,
        result.ok ? "kept" : null,
        status === "queued" ? null : Date.now(),
        job.id,
      ],
    )
    current = undefined

    const refs = { jobId: job.id, rootFolderId: job.root_id ?? undefined }
    if (result.ok && result.after) {
      await scanner.adopt(job.path, result.after).catch((error) => log.error(error))
      // The file remembers that this rule was fixed on it. If the rule still finds the problem, nothing fixes it again unasked.
      const known = db.query<{ fixed: string | null }, [string]>("select fixed from files where path = ?").get(job.path)
      if (known) db.run("update files set fixed = ? where path = ?", [JSON.stringify([...new Set([...(JSON.parse(known.fixed ?? "[]") as string[]), job.rule])]), job.path])
    } else if (!stopped) scanner.refresh(job.path)
    if (status === "done") bus.record("fixed", `Fixed ${basename(job.path)}`, refs)
    if (status === "failed") {
      bus.emit("job.failed", { id: job.id, error: result.error ?? "Unknown error" })
      bus.record("failed", `Couldn't fix ${basename(job.path)}. ${result.error}`, refs)
    }
    bus.emit("job.updated", { id: job.id, status, name: basename(job.path), original: result.ok ? "kept" : undefined, origin: (job.origin as Job["origin"]) ?? undefined })
    if (job.issue_id && job.root_id) bus.emit("issue.changed", { id: job.issue_id, rootFolderId: job.root_id })
  }

  function cancel(id: number) {
    const job = jobById(id)
    if (!job) throw new Refused("That fix is no longer there")
    if (current?.id === id) return current.abort.abort()
    if (job.status !== "queued") throw new Refused("That fix has already finished")
    db.run("update jobs set status = 'cancelled', finished_at = ? where id = ?", [Date.now(), id])
    bus.emit("job.updated", { id, status: "cancelled", name: basename(job.path) })
    if (job.issue_id && job.root_id) bus.emit("issue.changed", { id: job.issue_id, rootFolderId: job.root_id })
  }

  function kept(id: number) {
    const job = jobById(id)
    if (job?.status !== "done" || job.original !== "kept") throw new Refused("This fix no longer has an original to go back to")
    return job
  }

  async function restore(id: number) {
    const job = kept(id)
    if (busy(job.path) || waiting(job.path)) throw new Refused("Another fix is working on this file")
    restoring.add(job.path)
    try {
      await putBack(db, id)
    } catch (error) {
      throw new Refused(message(error))
    } finally {
      restoring.delete(job.path)
    }
    db.run("update jobs set original = 'restored' where id = ?", [id])
    await scanner.refresh(job.path)
    bus.record("restored", `Restored ${basename(job.path)}`, { jobId: id, rootFolderId: job.root_id ?? undefined })
    bus.emit("job.updated", { id, status: "done", name: basename(job.path), original: "restored" })
  }

  async function discard(id: number, outcome: "confirmed" | "expired") {
    const job = kept(id)
    await discardOriginal(db, id).catch((error) => {
      throw new Refused(message(error))
    })
    db.run("update jobs set original = ? where id = ?", [outcome, id])
    if (outcome === "confirmed") {
      bus.record("confirmed", `Confirmed ${basename(job.path)} as good`, { jobId: id, rootFolderId: job.root_id ?? undefined })
    }
    bus.emit("job.updated", { id, status: "done", name: basename(job.path), original: outcome })
  }

  // Removes originals that have been kept longer than the Recycling Bin setting allows.
  async function purge() {
    const before = Date.now() - setting(db, "recycleDays", 14) * day
    const old = db.query<{ id: number }, [number]>("select id from jobs where status = 'done' and original = 'kept' and finished_at < ?").all(before)
    for (const { id } of old) await discard(id, "expired").catch((error) => log.error(error))
    if (old.length) log.info(`Recycling Bin: removed ${old.length} original${old.length === 1 ? "" : "s"} past their keep time`)
  }

  // Run once at startup, before the queue starts: finishes or undoes anything a crash left half done.
  async function recover() {
    for (const repaired of await repair(db)) {
      if (repaired.outcome === "restored") db.run("update jobs set original = 'restored' where id = ?", [repaired.jobId])
      bus.record("warning", repaired.message, { jobId: repaired.jobId })
    }
    for (const job of db.query<JobRow, []>("select * from jobs where status = 'running'").all()) {
      const end = journalEnd(db, job.id)
      if (end.step === "done") {
        db.run("update jobs set status = 'done', progress = 1, phase = null, original = 'kept', recycle_path = ?, finished_at = ? where id = ?", [
          end.recyclePath ?? null,
          Date.now(),
          job.id,
        ])
      } else {
        const error = end.error ?? "Doctarr stopped while this fix was running. The original was not touched."
        db.run("update jobs set status = 'failed', phase = null, error = ?, finished_at = ? where id = ?", [error, Date.now(), job.id])
      }
    }
  }

  return {
    fix,
    fixMany,
    fixAll,
    cancel,
    restore,
    confirm: (id: number) => discard(id, "confirmed"),
    purge,
    recover,
    // Puts the fixes that were still waiting when the app last stopped back in line.
    resume() {
      for (const { id } of db.query<{ id: number }, []>("select id from jobs where status = 'queued' order by id").all()) enqueue(id)
    },
    busy,
    estimate,
    live: (id: number) => (current?.id === id ? current.live : undefined),
    idle: () => queue.onIdle(),
    async stop() {
      stopped = true
      queue.clear()
      current?.abort.abort()
      await queue.onIdle()
    },
  }
}

export type Jobs = ReturnType<typeof createJobs>
