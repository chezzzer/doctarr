import { lstat, readdir } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import type { Snapshot } from "./arr.ts"
import { below } from "./paths.ts"

// A local folder is taken to be another app's folder only when nearly every file the app tracks there is found in it.
// A wrong guess would make a whole library look untracked, so a few missing files are allowed and no more.
export const proven = (found: number, tracked: number) => tracked > 0 && found / tracked >= 0.9

export type Match = {
  // The folder as the other app names it, and the local folder it was compared with.
  remote: string
  local: string
  // How many files the app tracks in its folder, and how many of them are in the local one.
  tracked: number
  found: number
  proven: boolean
  // The tracked files that were found, by local path and by device and inode. A hardlink has another path but the same inode.
  paths: Set<string>
  inodes: Set<string>
  // Their sizes in bytes. A download the same size as one of them is very likely a copy of it.
  sizes: Set<number>
}

export const inode = (info: { dev: number; ino: number }) => `${info.dev}:${info.ino}`

// Looks under a local folder for the files an app tracks under one of its own.
export async function match(snapshot: Snapshot, remote: string, local: string): Promise<Match> {
  const rests = snapshot.files.map((file) => below(remote, file)).filter((rest) => rest !== undefined)
  const paths = new Set<string>()
  const inodes = new Set<string>()
  const sizes = new Set<number>()
  for (const [index, rest] of rests.entries()) {
    // If none of the first few are here, this is not the folder, and a big library is not walked for nothing.
    if (index === 25 && paths.size === 0) break
    const path = join(local, ...rest)
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile()) continue
    paths.add(path)
    inodes.add(inode(info))
    sizes.add(info.size)
  }
  return { remote, local, tracked: rests.length, found: paths.size, proven: proven(paths.size, rests.length), paths, inodes, sizes }
}

const usual = ["/media", "/data", "/mnt"]

// Folders worth trying as the local copy of another app's folder: the same path, the folders inside the given ones,
// then whatever is mounted where media usually is.
export async function candidates(remote: string, known: string[] = []) {
  const found = isAbsolute(remote) ? [remote] : []
  const folders = async (path: string) =>
    (await readdir(path, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(path, entry.name))
  for (const folder of known) found.push(...(await folders(folder)).slice(0, 40))
  for (const top of usual) {
    found.push(top)
    for (const first of (await folders(top)).slice(0, 40)) {
      found.push(first)
      found.push(...(await folders(first)).slice(0, 40))
    }
  }
  return [...new Set(found)]
}

// The local folder that holds an app's folder: one of the given folders first, then anything mounted that fits.
export async function locate(snapshot: Snapshot, remote: string, known: string[]) {
  let best: Match | undefined
  for (const local of [...known, ...(await candidates(remote, known))]) {
    const tried = await match(snapshot, remote, local)
    if (tried.proven) return tried
    if (tried.found > (best?.found ?? 0)) best = tried
  }
  return best
}
