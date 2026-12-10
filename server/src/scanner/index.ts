import { stat } from "node:fs/promises"
import { basename, sep } from "node:path"
import { watch, type FSWatcher } from "chokidar"
import { fdir } from "fdir"
import PQueue from "p-queue"
import { rootById, roots, setting, type Db, type FileRow, type RootRow } from "../db/index.ts"
import type { Bus } from "../events/index.ts"
import { isMedia } from "../media.ts"
import { probe, type Probe } from "../probe/ffprobe.ts"
import { profileById } from "../profiles/index.ts"
import { evaluate } from "../rules/index.ts"
import { quietFor } from "../settled.ts"

type Log = { warn(message: string): void; error(message: unknown): void }

type Deps = {
  db: Db
  bus: Bus
  settleMs: number
  // True while a fix is working on the file, so the scanner keeps its hands off it.
  busy: (path: string) => boolean
  log: Log
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
// A timer can't hold more than this many milliseconds. A longer one fires at once.
const longestTimer = 2 ** 31 - 1

// Media files under a folder. Dot-folders are skipped, which also hides our own temp and recycle folders.
const crawl = async (dir: string) =>
  (
    await new fdir({ excludeSymlinks: true })
      .withFullPaths()
      .exclude((name) => name.startsWith("."))
      .filter((path) => isMedia(path) && !basename(path).startsWith("."))
      .crawl(dir)
      .withPromise()
  ).sort()

export function createScanner({ db, bus, settleMs, busy, log }: Deps) {
  const watchers = new Map<number, FSWatcher>()
  const timers = new Map<string, Timer>()
  const scans = new Map<number, { done: number; total: number }>()
  // One piece of disk work at a time, so a scan and the watcher never probe side by side.
  const work = new PQueue({ concurrency: 1 })
  let stopped = false

  const queue = (task: () => Promise<unknown>) =>
    work.add(task).then(
      () => {},
      (error) => error?.name === "AbortError" || log.error(error),
    )

  const fileAt = (path: string) => db.query<FileRow, [string]>("select * from files where path = ?").get(path) ?? undefined
  const rootOf = (path: string) => roots(db).find((root) => path.startsWith(root.path + sep))

  // Brings a file's issues in line with what the rules say about its probe.
  function sync(root: RootRow, file: FileRow) {
    const probed = file.probe ? (JSON.parse(file.probe) as Probe) : undefined
    const ctx = { profile: profileById(root.profile), language: root.language, path: file.path }
    const found = probed ? evaluate(probed, ctx) : []
    const known = db.query<{ id: number; rule: string }, [number]>("select id, rule from issues where file_id = ?").all(file.id)
    const hardlinked = file.nlink > 1 && !setting(db, "allowHardlinks", false)

    for (const issue of found) {
      const values = [
        issue.severity,
        issue.title,
        issue.detail,
        JSON.stringify(issue.proposal ?? {}),
        issue.proposal ? 1 : 0,
        issue.proposal && hardlinked ? "hardlinked" : null,
      ]
      const existing = known.find((k) => k.rule === issue.rule)
      if (existing) {
        db.run("update issues set severity = ?, title = ?, detail = ?, data = ?, fixable = ?, blocked = ? where id = ?", [...values, existing.id])
        continue
      }
      const { lastInsertRowid } = db.run(
        "insert into issues (severity, title, detail, data, fixable, blocked, file_id, rule, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [...values, file.id, issue.rule, Date.now()],
      )
      bus.emit("issue.created", { id: Number(lastInsertRowid), rootFolderId: root.id, rule: issue.rule, path: file.path })
    }
    for (const old of known) {
      if (found.some((issue) => issue.rule === old.rule)) continue
      db.run("delete from issues where id = ?", [old.id])
      bus.emit("issue.changed", { id: old.id, rootFolderId: root.id })
    }
  }

  function forget(file: FileRow) {
    const gone = db.query<{ id: number }, [number]>("select id from issues where file_id = ?").all(file.id)
    db.run("delete from files where id = ?", [file.id])
    for (const { id } of gone) bus.emit("issue.changed", { id, rootFolderId: file.root_id })
  }

  // A file that changed by itself is a new file, so what was fixed on the old one is forgotten. `ours` keeps it, for a file a fix just wrote.
  function save(root: RootRow, path: string, info: { size: number; mtimeMs: number; nlink: number }, probed?: Probe, error?: string, ours = false) {
    db.run(
      `insert into files (root_id, path, size, mtime, nlink, probe, probe_error, scanned_at) values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (path) do update set root_id = excluded.root_id, size = excluded.size, mtime = excluded.mtime, nlink = excluded.nlink,
         probe = excluded.probe, probe_error = excluded.probe_error, scanned_at = excluded.scanned_at${ours ? "" : ", fixed = null"}`,
      [root.id, path, info.size, Math.round(info.mtimeMs), info.nlink, probed ? JSON.stringify(probed) : null, error ?? null, Date.now()],
    )
    sync(root, fileAt(path)!)
  }

  function later(path: string, ms: number) {
    clearTimeout(timers.get(path))
    timers.set(
      path,
      setTimeout(() => {
        timers.delete(path)
        queue(() => visit(path))
      }, Math.min(Math.max(ms, 0), longestTimer)),
    )
  }

  // Looks at one file. It is probed only when it is new or changed, and only once it has stopped changing.
  async function check(root: RootRow, path: string) {
    if (busy(path)) return
    const info = await stat(path).catch(() => undefined)
    const known = fileAt(path)
    if (!info?.isFile()) {
      if (known) forget(known)
      return
    }
    if (known && known.size === info.size && known.mtime === Math.round(info.mtimeMs)) {
      if (known.nlink !== info.nlink) db.run("update files set nlink = ? where id = ?", [info.nlink, known.id])
      sync(root, { ...known, nlink: info.nlink })
      return
    }
    const wait = settleMs - quietFor(info)
    if (wait > 0) return later(path, wait + 500)
    const result = await probe(path).then(
      (probed) => ({ probed, error: undefined }),
      (error) => ({ probed: undefined, error: message(error) }),
    )
    save(root, path, info, result.probed, result.error)
  }

  // Something changed at this path: a file, a folder that appeared, or something that went away.
  async function visit(path: string) {
    const root = rootOf(path)
    if (!root) return
    const info = await stat(path).catch(() => undefined)
    if (!info) {
      if (busy(path)) return
      const under = path + sep
      const gone = db
        .query<FileRow, [string, string]>("select * from files where path = ?1 or substr(path, 1, length(?2)) = ?2")
        .all(path, under)
      gone.forEach(forget)
    } else if (info.isDirectory()) {
      for (const file of await crawl(path)) await check(root, file)
    } else if (isMedia(path)) {
      await check(root, path)
    }
  }

  function progress(rootId: number) {
    const state = scans.get(rootId)
    bus.emit("scan.progress", { rootFolderId: rootId, scanning: !!state, done: state?.done ?? 0, total: state?.total ?? 0 })
  }

  function scan(rootId: number) {
    if (scans.has(rootId)) return work.onIdle()
    scans.set(rootId, { done: 0, total: 0 })
    progress(rootId)
    return queue(async () => {
      const root = rootById(db, rootId)
      const state = scans.get(rootId)!
      try {
        if (!root) return
        const paths = await crawl(root.path)
        const known = db.query<FileRow, [number]>("select * from files where root_id = ?").all(rootId)
        if (!paths.length && known.length) {
          // An empty folder where there used to be files is far more often an unmounted drive than a deleted library.
          bus.record("warning", `${root.name} looks empty, so nothing was changed. Is the drive mounted?`, { rootFolderId: rootId })
          return
        }
        state.total = paths.length
        let sent = 0
        for (const path of paths) {
          if (stopped) return
          await check(root, path)
          state.done++
          if (Date.now() - sent > 200) {
            sent = Date.now()
            progress(rootId)
          }
        }
        const seen = new Set(paths)
        for (const file of known) if (!seen.has(file.path) && !busy(file.path)) forget(file)
        db.run("update root_folders set scanned_at = ? where id = ?", [Date.now(), rootId])
        const { issues } = db
          .query<{ issues: number }, [number]>(
            "select count(*) as issues from issues i join files f on f.id = i.file_id where f.root_id = ? and i.status = 'open'",
          )
          .get(rootId)!
        const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
        bus.record("scan", `Checked ${root.name}, ${count(paths.length, "file")}, ${count(issues, "issue")}`, { rootFolderId: rootId })
      } finally {
        scans.delete(rootId)
        progress(rootId)
      }
    })
  }

  function watchRoot(root: RootRow) {
    unwatch(root.id)
    const watcher = watch(root.path, {
      ignored: (path) => path !== root.path && basename(path).startsWith("."),
      ignoreInitial: true,
      followSymlinks: false,
      ignorePermissionErrors: true,
    })
    // A file that is being written fires many events. They are folded into one look, two seconds after the last.
    watcher.on("all", (_event, path) => later(path, 2000))
    watcher.on("error", (error) => log.warn(`Watching ${root.path} hit a problem, the nightly scan still covers it: ${message(error)}`))
    watchers.set(root.id, watcher)
  }

  function unwatch(rootId: number) {
    watchers.get(rootId)?.close()
    watchers.delete(rootId)
  }

  return {
    scan,
    scanAll: () => Promise.all(roots(db).map((root) => scan(root.id))),
    scanning: (rootId: number) => scans.get(rootId),
    // Resolves once every scan and file check asked for so far has finished.
    idle: () => work.onIdle(),

    start() {
      for (const root of roots(db)) {
        watchRoot(root)
        scan(root.id)
      }
    },

    stop() {
      stopped = true
      work.clear()
      for (const id of [...watchers.keys()]) unwatch(id)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      return work.onIdle()
    },

    addRoot(root: RootRow) {
      watchRoot(root)
      return scan(root.id)
    },

    removeRoot: unwatch,

    // Re-reads a file the app itself just changed or put back.
    refresh: (path: string) => queue(() => visit(path)),

    // Takes the probe of a file that a fix has just written and verified, without probing it again.
    async adopt(path: string, probed: Probe) {
      const root = rootOf(path)
      const info = await stat(path).catch(() => undefined)
      if (root && info) save(root, path, info, probed, undefined, true)
    },

    // Runs the rules again over what is already known, after a profile, language or setting changed.
    reevaluate(rootId?: number) {
      db.transaction(() => {
        for (const root of roots(db)) {
          if (rootId !== undefined && root.id !== rootId) continue
          for (const file of db.query<FileRow, [number]>("select * from files where root_id = ?").all(root.id)) sync(root, file)
        }
      })()
    },
  }
}

export type Scanner = ReturnType<typeof createScanner>
