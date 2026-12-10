import { lstat, mkdir, rename, rm, rmdir } from "node:fs/promises"
import { basename, dirname, join, relative, sep } from "node:path"
import type { BinItem, RecycleBin, RemoveRequest, RemoveResult } from "../api/types.ts"
import { setting, type Db, type JobRow } from "../db/index.ts"
import type { Bus } from "../events/index.ts"
import { Refused, type Jobs } from "../jobs/index.ts"
import type { UntrackedFinder } from "../untracked/index.ts"

type Log = { info(message: string): void; error(message: unknown): void }
type Deps = { db: Db; bus: Bus; jobs: Jobs; untracked: UntrackedFinder; log: Log }

type Row = {
  id: number
  path: string
  bin_path: string
  root: string
  kind: "folder" | "file"
  size: number
  files: number
  status: "moving" | "kept" | "restoring" | "restored" | "deleted"
  created_at: number
  finished_at: number | null
}

export const binName = ".doctarr-recycle"
const day = 24 * 60 * 60_000

const exists = (path: string) => lstat(path).then(() => true, () => false)
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const inside = (child: string, parent: string) => child.startsWith(parent + sep)

// Says why a move failed in words that point at the cause.
function plain(error: unknown) {
  const code = (error as { code?: string }).code
  if (code === "EXDEV") return "It is on a different disk from its library folder, so it can't go in that folder's Recycling Bin"
  if (code === "EACCES" || code === "EPERM") return "Doctarr isn't allowed to move it. Check that PUID and PGID own your media"
  if (code === "ENOENT") return "It is no longer there"
  return message(error)
}

// Removes empty folders from `dir` up to and including `top`. It never goes above `top`.
async function prune(dir: string, top: string) {
  while (dir === top || inside(dir, top)) {
    if (!(await rmdir(dir).then(() => true, () => false))) return
    if (dir === top) return
    dir = dirname(dir)
  }
}

// The Recycling Bin for things removed from a library. A removal is a rename into the library folder's own
// bin, so it costs no space, and it is written down before it happens so a crash can't lose track of it.
export function createBin({ db, bus, jobs, untracked, log }: Deps) {
  const row = (id: number) => db.query<Row, [number]>("select * from removals where id = ?").get(id) ?? undefined
  const keepFor = () => setting(db, "recycleDays", 14) * day
  const binOf = (root: string) => join(root, binName)

  function kept(id: number) {
    const found = row(id)
    if (found?.status !== "kept") throw new Refused("It is no longer in the Recycling Bin")
    return found
  }

  async function move(item: { path: string; root: string; kind: "folder" | "file"; size: number; files: number }) {
    if (!inside(item.path, item.root)) throw new Error("It is not inside its library folder")
    const info = await lstat(item.path)
    if (info.isSymbolicLink()) throw new Error("It is a link to somewhere else")
    if ((await lstat(item.root)).dev !== info.dev) throw Object.assign(new Error(), { code: "EXDEV" })

    const date = new Date().toISOString().slice(0, 10)
    const within = relative(item.root, item.path)
    let binPath = join(binOf(item.root), date, within)
    if (await exists(binPath)) binPath = join(binOf(item.root), `${date}-${Date.now()}`, within)

    const { lastInsertRowid } = db.run(
      "insert into removals (path, bin_path, root, kind, size, files, status, created_at) values (?, ?, ?, ?, ?, ?, 'moving', ?)",
      [item.path, binPath, item.root, item.kind, item.size, item.files, Date.now()],
    )
    const id = Number(lastInsertRowid)
    try {
      await mkdir(dirname(binPath), { recursive: true })
      await rename(item.path, binPath)
    } catch (error) {
      db.run("delete from removals where id = ?", [id])
      await prune(dirname(binPath), binOf(item.root))
      throw error
    }
    db.run("update removals set status = 'kept' where id = ?", [id])
    return id
  }

  const view = (found: Row): BinItem => ({
    from: "untracked",
    id: found.id,
    name: basename(found.path),
    path: found.path,
    kind: found.kind,
    size: found.size,
    files: found.files,
    at: found.created_at,
    expiresAt: found.created_at + keepFor(),
  })

  // The originals fixes left behind are in the same bin, so they are listed with the rest.
  const original = (job: JobRow): BinItem => ({
    from: "fix",
    id: job.id,
    name: basename(job.path),
    path: job.path,
    kind: "file",
    size: job.size ?? 0,
    files: 1,
    at: job.finished_at ?? job.created_at,
    expiresAt: (job.finished_at ?? job.created_at) + keepFor(),
  })

  function list(): RecycleBin {
    const removed = db.query<Row, []>("select * from removals where status = 'kept'").all().map(view)
    const originals = db.query<JobRow, []>("select * from jobs where status = 'done' and original = 'kept' and kind = 'rewrite'").all().map(original)
    const items = [...removed, ...originals].sort((a, b) => b.at - a.at)
    return { days: setting(db, "recycleDays", 14), bytes: items.reduce((sum, item) => sum + item.size, 0), items }
  }

  async function restore(id: number) {
    const found = kept(id)
    if (await exists(found.path)) throw new Refused(`Something else is at ${found.path} now, so ${basename(found.path)} can't be put back`)
    if (!(await exists(found.bin_path))) {
      db.run("update removals set status = 'deleted', finished_at = ? where id = ?", [Date.now(), id])
      throw new Refused(`${basename(found.path)} is gone from the Recycling Bin on disk`)
    }
    db.run("update removals set status = 'restoring' where id = ?", [id])
    try {
      await mkdir(dirname(found.path), { recursive: true })
      await rename(found.bin_path, found.path)
    } catch (error) {
      db.run("update removals set status = 'kept' where id = ?", [id])
      throw new Refused(plain(error))
    }
    db.run("update removals set status = 'restored', finished_at = ? where id = ?", [Date.now(), id])
    await prune(dirname(found.bin_path), binOf(found.root))
    return found
  }

  // Deletes it for good. The path is checked first so nothing outside a Recycling Bin can ever be deleted from here.
  async function discard(id: number) {
    const found = kept(id)
    if (!inside(found.bin_path, binOf(found.root))) throw new Refused("That is not in a Recycling Bin")
    await rm(found.bin_path, { recursive: true, force: true }).catch((error) => {
      throw new Refused(plain(error))
    })
    db.run("update removals set status = 'deleted', finished_at = ? where id = ?", [Date.now(), id])
    await prune(dirname(found.bin_path), binOf(found.root))
    return found
  }

  const changed = () => {
    untracked.forget()
    bus.emit("bin.changed", {})
  }

  return {
    list,

    // Moves untracked things to the Recycling Bin. Everything is looked up again first: the list the person
    // chose from may be minutes old, and by now an app may track the file or be about to import it.
    async remove({ items }: RemoveRequest): Promise<RemoveResult> {
      const fresh = await untracked.list(true)
      if (fresh.problem) throw new Refused(fresh.problem)
      const active = db.query<{ path: string }, []>("select path from jobs where status in ('queued', 'running')").all()
      const result: RemoveResult = { removed: [], skipped: [] }

      for (const want of items) {
        const item = fresh.items.find((candidate) => candidate.path === want.path)
        const skip = (reason: string) => result.skipped.push({ path: want.path, name: basename(want.path), reason })
        if (!item) skip("It is no longer on the untracked list")
        else if (item.size !== want.size || item.changedAt !== want.changedAt) skip("It changed since it was listed. Look at it again first")
        else if (active.some((job) => job.path === item.path || inside(job.path, item.path))) skip("A fix is waiting or running on a file in it")
        else {
          try {
            result.removed.push({ id: await move(item), path: item.path, name: item.name, size: item.size })
          } catch (error) {
            skip(plain(error))
          }
        }
      }

      if (result.removed.length) {
        const [first] = result.removed
        const what = result.removed.length === 1 ? first!.name : `${result.removed.length} untracked items`
        bus.record("removed", `Moved ${what} to the Recycling Bin`)
        changed()
      }
      return result
    },

    async restore(id: number) {
      const found = await restore(id)
      bus.record("restored", `Put ${basename(found.path)} back`)
      changed()
    },

    async discard(id: number) {
      const found = await discard(id)
      bus.record("removed", `Deleted ${basename(found.path)} from the Recycling Bin`)
      changed()
    },

    // Puts back or deletes anything in the bin, whether a fix left it there or it was removed as untracked.
    async act(action: "restore" | "delete", items: { from: BinItem["from"]; id: number }[]) {
      const failed: { id: number; from: BinItem["from"]; reason: string }[] = []
      let done = 0
      // A fix's original writes its own line in the activity list when it is confirmed. Removed things are summed up in one.
      let deleted = 0
      for (const { from, id } of items) {
        try {
          if (from === "fix") await (action === "restore" ? jobs.restore(id) : jobs.confirm(id))
          else if (action === "restore") {
            const found = await restore(id)
            bus.record("restored", `Put ${basename(found.path)} back`)
          } else {
            await discard(id)
            deleted++
          }
          done++
        } catch (error) {
          if (!(error instanceof Refused)) log.error(error)
          failed.push({ id, from, reason: message(error) })
        }
      }
      if (deleted) bus.record("removed", `Deleted ${deleted === 1 ? "1 item" : `${deleted} items`} from the Recycling Bin`)
      if (done) changed()
      return { done, failed }
    },

    // Deletes what has been in the bin longer than the Recycling Bin setting allows.
    async purge() {
      const old = db.query<{ id: number }, [number]>("select id from removals where status = 'kept' and created_at < ?").all(Date.now() - keepFor())
      for (const { id } of old) await discard(id).catch((error) => log.error(error))
      if (old.length) {
        log.info(`Recycling Bin: deleted ${old.length} removed item${old.length === 1 ? "" : "s"} past their keep time`)
        changed()
      }
    },

    // Run once at startup: settles any move a crash cut short, by looking at where the thing is now.
    async recover() {
      for (const found of db.query<Row, []>("select * from removals where status in ('moving', 'restoring')").all()) {
        const [here, binned] = await Promise.all([exists(found.path), exists(found.bin_path)])
        if (binned && !here) db.run("update removals set status = 'kept' where id = ?", [found.id])
        else if (found.status === "moving") db.run("delete from removals where id = ?", [found.id])
        else db.run("update removals set status = 'restored', finished_at = ? where id = ?", [Date.now(), found.id])
        if (binned && here) bus.record("warning", `${basename(found.path)} is both in its folder and in the Recycling Bin after a restart. The copy in ${found.bin_path} was left where it is.`)
      }
    },
  }
}

export type Bin = ReturnType<typeof createBin>
