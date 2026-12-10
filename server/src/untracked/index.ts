import { lstat, readdir } from "node:fs/promises"
import { dirname, join, sep } from "node:path"
import type { Untracked, UntrackedFolder, UntrackedItem } from "../api/types.ts"
import { ConnectionError, type Snapshot } from "../connections/arr.ts"
import type { Connections } from "../connections/index.ts"
import { inode, locate, type Match } from "../connections/claims.ts"
import { below, lastPiece, localPath, pieces } from "../connections/paths.ts"
import { roots, setting, type Db } from "../db/index.ts"
import { isMedia } from "../media.ts"

export type Source = { id: number; name: string; snapshot: Snapshot }

type Options = {
  sources: Source[]
  // Folders to try first when looking for an app's folder, such as the root folders.
  known: string[]
  // Folders finished downloads land in.
  downloads?: string[]
  // Anything that changed more recently than this is left alone: it may still be on its way into a library.
  minAgeMs: number
  now?: number
}

type Claim = { source: Source; remote: string; unmapped?: string[]; match: Match }
type Entry = { path: string; size: number; changedAt: number; video: boolean }

// Folders a player or a NAS keeps for itself. They are never anyone's forgotten download.
const system = new Set(["lost+found", "@eadir", "#recycle", "$recycle.bin", "system volume information", "@recycle", "@recently-snapshot"])
// Plex and Jellyfin read extras from folders and file names like these, so a video there is meant to be there.
const extras = new Set(["behind the scenes", "deleted scenes", "featurettes", "interviews", "scenes", "shorts", "trailers", "other", "extras", "specials"])
const extraFile = /-(behindthescenes|deleted|featurette|interview|scene|short|trailer|other)$/i

const hidden = (name: string) => name.startsWith(".") || system.has(name.toLowerCase())
const same = (a: string, b: string) => pieces(a).join("/") === pieces(b).join("/")
const within = (child: string, parent: string) => child === parent || child.startsWith(parent + sep)
const stem = (name: string) => name.replace(/\.[^.]+$/, "")

// What is directly in a folder, less what is hidden, linked or not a file or folder.
const listing = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => !hidden(entry.name) && !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()))

// Every file under a folder. Dot-folders and symlinks are skipped, which also leaves Doctarr's own bin and temp folders out.
async function survey(dir: string, found: Entry[] = []) {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (hidden(entry.name) || entry.isSymbolicLink()) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await survey(path, found)
    else if (entry.isFile()) found.push({ path, size: 0, changedAt: 0, video: isMedia(entry.name) })
  }
  return found
}

// A move into the folder changes ctime and leaves mtime alone, so the later of the two says when it last changed.
const changed = (info: { mtimeMs: number; ctimeMs: number }) => Math.floor(Math.max(info.mtimeMs, info.ctimeMs))

// Lists what is in the folders other apps keep that none of them track. It only reads.
export async function findUntracked({ sources, known, downloads = [], minAgeMs, now = Date.now() }: Options): Promise<Untracked> {
  const claims = new Map<string, Claim[]>()
  const folders: UntrackedFolder[] = []
  const empty: { source: Source; remote: string }[] = []

  for (const source of sources) {
    for (const root of source.snapshot.roots) {
      const app = { id: source.id, name: source.name, remote: root.path }
      if (!source.snapshot.files.some((file) => below(root.path, file))) {
        empty.push({ source, remote: root.path })
        continue
      }
      // The folder is taken as the app's only when nearly every file it tracks is found in it.
      // Without that proof a wrong guess would make a whole library look untracked.
      const match = await locate(source.snapshot, root.path, known)
      if (!match?.proven) {
        folders.push({ apps: [app], items: 0, recent: 0, held: 0, problem: "Not found in this container. Mount the folder into Doctarr to compare it." })
        continue
      }
      claims.set(match.local, [...(claims.get(match.local) ?? []), { source, remote: root.path, unmapped: root.unmapped, match }])
    }
  }

  // An app that keeps a folder but tracks nothing in it can't vouch for anything there, so that folder lists nothing.
  const silenced = new Map<string, string>()
  for (const { source, remote } of empty) {
    const shared = [...claims].find(([local, list]) => same(local, remote) || list.some((claim) => same(claim.remote, remote)))
    if (shared) silenced.set(shared[0], `${source.name} keeps this folder too and tracks no files in it yet, so nothing is listed.`)
    else {
      folders.push({ apps: [{ id: source.id, name: source.name, remote }], items: 0, recent: 0, held: 0, problem: "Holds no files yet, so it can't be matched to a folder here." })
    }
  }

  // Everything any app tracks, wherever it is. A file one app tracks is never untracked because another doesn't.
  const paths = new Set<string>()
  const inodes = new Set<string>()
  const sizes = new Set<number>()
  const titleFolders = new Set<string>()
  const titleInodes = new Set<string>()
  const queued = new Set<string>()
  for (const [local, list] of claims) {
    for (const claim of list) {
      for (const path of claim.match.paths) paths.add(path)
      for (const id of claim.match.inodes) inodes.add(id)
      for (const size of claim.match.sizes) sizes.add(size)
      for (const folder of claim.source.snapshot.folders) {
        const path = localPath(claim.remote, local, folder)
        if (!path) continue
        // The folder and every folder above it, so a title kept two levels down still marks the one on top.
        for (let dir = path; dir !== local && dir.length > local.length; dir = dirname(dir)) titleFolders.add(dir)
        const info = await lstat(path).catch(() => undefined)
        if (info?.isDirectory()) titleInodes.add(inode(info))
      }
    }
  }
  // Folders a download client sorts its downloads into, by name.
  const categories = new Set<string>()
  for (const source of sources) {
    for (const size of source.snapshot.sizes) sizes.add(size)
    for (const category of source.snapshot.categories) categories.add(category.toLowerCase())
    for (const item of source.snapshot.queue) {
      if (item.title) queued.add(item.title.toLowerCase())
      if (!item.path) continue
      queued.add(lastPiece(item.path).toLowerCase())
      // The folder a queued download sits in is where its category's downloads go.
      const parent = pieces(item.path).at(-2)
      if (parent) categories.add(parent.toLowerCase())
    }
  }

  // Too new to judge, or named in a queue: an app may be about to import it.
  // For a download every folder and file inside it is looked up too, so a folder holding a queued download is left alone whole.
  const waiting = (item: UntrackedItem, inner: string[] = []) =>
    (minAgeMs > 0 && now - item.changedAt < minAgeMs) || [item.name, ...inner].some((name) => queued.has(name.toLowerCase()) || queued.has(stem(name).toLowerCase()))

  // A hardlink to a tracked file is the same file under another name.
  const tracked = (path: string, info: { dev: number; ino: number }) => paths.has(path) || inodes.has(inode(info))

  const items: UntrackedItem[] = []
  for (const [local, list] of claims) {
    const folder: UntrackedFolder = {
      path: local,
      apps: list.map((claim) => ({ id: claim.source.id, name: claim.source.name, remote: claim.remote })),
      items: 0,
      recent: 0,
      held: 0,
      problem: silenced.get(local),
    }
    folders.push(folder)
    if (folder.problem) continue

    // What each app that says so itself calls unmapped here. A folder has to be on every such list to be listed.
    const witnesses = list.flatMap((claim) => (claim.unmapped ? [new Set(claim.unmapped.flatMap((path) => localPath(claim.remote, local, path) ?? []))] : []))
    const candidates: (UntrackedItem & { top: boolean })[] = []

    for (const entry of await readdir(local, { withFileTypes: true }).catch(() => [])) {
      if (hidden(entry.name) || entry.isSymbolicLink()) continue
      const path = join(local, entry.name)
      // Another app's folder inside this one is that app's business.
      if ([...claims.keys()].some((other) => other !== local && within(other, path))) continue

      const info = await lstat(path).catch(() => undefined)
      if (!info) continue
      if (entry.isFile()) {
        if (!isMedia(entry.name) || tracked(path, info)) continue
        candidates.push({ path, name: entry.name, root: local, kind: "file", from: "library", size: info.size, files: 1, videos: 1, changedAt: changed(info), top: false })
        continue
      }
      if (!entry.isDirectory()) continue

      let holdsTracked = titleFolders.has(path) || titleInodes.has(inode(info))
      const loose: Entry[] = []
      for (const file of await survey(path)) {
        // A tracked file is known by its path, so only the others are worth a look at the disk.
        if (paths.has(file.path)) {
          holdsTracked = true
          continue
        }
        const stats = await lstat(file.path).catch(() => undefined)
        if (!stats) continue
        if (file.video && tracked(file.path, stats)) holdsTracked = true
        else loose.push({ ...file, size: stats.size, changedAt: changed(stats) })
      }

      if (!holdsTracked) {
        candidates.push({
          path,
          name: entry.name,
          root: local,
          kind: "folder",
          from: "library",
          size: loose.reduce((sum, file) => sum + file.size, 0),
          files: loose.length,
          videos: loose.filter((file) => file.video).length,
          changedAt: Math.max(changed(info), ...loose.map((file) => file.changedAt)),
          top: true,
        })
        continue
      }
      // In a folder an app does track, only a video it doesn't know is worth a look. Subtitles, artwork and extras stay.
      for (const file of loose) {
        if (!file.video) continue
        const parts = below(path, file.path) ?? []
        const name = parts.at(-1)!
        if (parts.slice(0, -1).some((part) => extras.has(part.toLowerCase())) || extraFile.test(stem(name))) continue
        candidates.push({ path: file.path, name, root: local, inside: entry.name, kind: "file", from: "library", size: file.size, files: 1, videos: 1, changedAt: file.changedAt, top: false })
      }
    }

    for (const { top, ...item } of candidates) {
      if (waiting(item)) folder.recent++
      else if (top && witnesses.some((unmapped) => !unmapped.has(item.path))) folder.held++
      else items.push(item)
    }
    folder.items = items.filter((item) => item.root === local).length
  }

  // A download folder is not a library: everything in it is a download, so each thing in it is one item.
  // A folder named after a download category is opened instead, and each thing in that is one item.
  for (const path of downloads) {
    const folder: UntrackedFolder = { path, apps: [], downloads: true, items: 0, recent: 0, held: 0 }
    folders.push(folder)
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isDirectory()) folder.problem = "Not found in this container. Mount the folder into Doctarr to look through it."
    // Without an app to ask there is no telling which downloads are still being handled.
    else if (!sources.length) folder.problem = "Connect Radarr or Sonarr first, so the downloads they are still handling are left alone."
    else if ([...claims.keys()].some((local) => within(local, path) || within(path, local))) folder.problem = "It overlaps a library folder, so it isn't looked through as downloads."
    if (folder.problem) continue

    const entries = []
    for (const entry of await listing(path)) {
      if (entry.isDirectory() && categories.has(entry.name.toLowerCase())) {
        for (const inner of await listing(join(path, entry.name))) entries.push({ entry: inner, full: join(path, entry.name, inner.name) })
      } else entries.push({ entry, full: join(path, entry.name) })
    }

    for (const { entry, full } of entries) {
      const top = await lstat(full).catch(() => undefined)
      if (!top) continue
      const files = entry.isFile() ? [{ path: full, size: 0, changedAt: 0, video: isMedia(entry.name) }] : await survey(full)
      const stats = []
      const inner = new Set<string>()
      for (const file of files) {
        for (const piece of below(full, file.path) ?? []) inner.add(piece)
        const found = await lstat(file.path).catch(() => undefined)
        if (found) stats.push({ video: file.video, size: found.size, changedAt: changed(found), linked: found.nlink > 1 || inodes.has(inode(found)) })
      }
      const videos = stats.filter((file) => file.video)
      const copy = videos.length > 0 && videos.every((file) => file.linked)
      const item: UntrackedItem = {
        path: full,
        name: entry.name,
        root: path,
        kind: entry.isDirectory() ? "folder" : "file",
        from: "downloads",
        // Hardlinked into a library, or still shared with a torrent client: the same bytes are kept elsewhere.
        copy: copy || undefined,
        // Two different videos of a megabyte or more are almost never the same size to the byte.
        imported: (!copy && videos.length > 0 && videos.every((file) => file.linked || (file.size >= sameSize && sizes.has(file.size)))) || undefined,
        size: stats.reduce((sum, file) => sum + file.size, 0),
        files: stats.length,
        videos: videos.length,
        changedAt: Math.max(changed(top), ...stats.map((file) => file.changedAt)),
      }
      if (waiting(item, [...inner])) folder.recent++
      else items.push(item)
    }
    folder.items = items.filter((item) => item.root === path).length
  }

  items.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))
  return { checkedAt: now, folders, items }
}

const day = 24 * 60 * 60_000
const sameSize = 1024 * 1024

// Keeps the last list for a minute, since making it reads every folder the other apps keep.
export function createUntracked({ db, connections }: { db: Db; connections: Connections }) {
  let held: { at: number; list: Untracked } | undefined
  let working: Promise<Untracked> | undefined

  async function build(again: boolean): Promise<Untracked> {
    const sources: Source[] = []
    for (const connection of connections.rows()) {
      try {
        sources.push({ id: connection.id, name: connection.name, snapshot: await connections.snapshot(connection.id, again ? 0 : undefined) })
      } catch (error) {
        if (!(error instanceof ConnectionError)) throw error
        // With one app silent there is no telling what it tracks, so nothing at all is listed.
        return { checkedAt: Date.now(), folders: [], items: [], problem: `${error.message}. Nothing is listed until it answers.` }
      }
    }
    return findUntracked({
      sources,
      known: roots(db).map((root) => root.path),
      downloads: setting<string[]>(db, "downloadFolders", []),
      minAgeMs: setting(db, "untrackedDays", 7) * day,
    })
  }

  return {
    // `again` asks every app afresh and reads the folders again.
    list(again = false) {
      if (!again && held && Date.now() - held.at < 60_000) return Promise.resolve(held.list)
      working ??= build(again)
        .then((list) => {
          held = { at: Date.now(), list }
          return list
        })
        .finally(() => (working = undefined))
      return working
    },
    forget() {
      held = undefined
    },
  }
}

export type UntrackedFinder = ReturnType<typeof createUntracked>
