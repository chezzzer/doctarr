import { afterAll, beforeAll, expect, test } from "bun:test"
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { BinResult, RecycleBin, RemoveResult, Untracked, UntrackedItem } from "../server/src/api/types.ts"
import { createApp, type App } from "../server/src/app.ts"
import { loadConfig } from "../server/src/config.ts"
import { stubArr } from "./arr-stub.ts"
import { cleanup, exists, scratch } from "./fixtures.ts"

const home = join(scratch, `bin-${crypto.randomUUID().slice(0, 8)}`)
const local = join(home, "movies")
const films = ["Alpha (2001)", "Bravo (2002)", "Charlie (2003)", "Delta (2004)"]
const forgotten = ["Forgotten (1999)", "Lost (1998)", "Stale (1997)", "Gone (1996)", "Old (1995)"]

let doctarr: App
let radarr: ReturnType<typeof stubArr>

async function touch(path: string, text = "x") {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

async function api<T>(path: string, method = "GET", body?: unknown) {
  const response = await doctarr.app.inject({
    method: method as "GET",
    url: `/api/v1${path}`,
    headers: { "x-api-key": doctarr.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
    payload: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.statusCode, body: response.json() as T }
}

const listed = async () => (await api<Untracked>("/untracked?again=true")).body.items
const pick = (items: UntrackedItem[], name: string) => items.find((item) => item.name === name)!
const remove = (...items: { path: string; size: number; changedAt: number }[]) => api<RemoveResult>("/untracked/remove", "POST", { items })
const bin = async () => (await api<RecycleBin>("/recyclebin")).body
const binned = async (name: string) => (await bin()).items.find((item) => item.name === name)!

beforeAll(async () => {
  for (const film of films) await touch(join(local, film, `${film}.mkv`))
  for (const name of forgotten) {
    await touch(join(local, name, `${name}.mkv`), `the film ${name}`)
    await touch(join(local, name, "Subs", "english.srt"), "1")
  }
  await touch(join(local, "Alpha (2001)", "Alpha.2001.older.mkv"), "an older copy")

  radarr = stubArr({
    kind: "radarr",
    roots: ["/films"],
    movies: films.map((film) => ({ folder: `/films/${film}`, file: `/films/${film}/${film}.mkv` })),
    unmapped: forgotten.map((name) => `/films/${name}`),
  })
  const config = loadConfig({ CONFIG_DIR: join(home, "config"), PORT: "0", WEB_DIR: join(home, "no-web") })
  doctarr = await createApp({ ...config, log: false, watch: false })
  await api("/rootfolder", "POST", { path: local, kind: "movies", profile: "generic", mode: "report" })
  await api("/connection", "POST", { kind: "radarr", url: radarr.url, key: radarr.key })
  await api("/config", "PUT", { untrackedDays: 0 })
})

afterAll(async () => {
  radarr?.stop()
  await doctarr?.stop()
  await cleanup(home)
})

test("a removed folder goes to the library's own bin and comes back whole", async () => {
  const item = pick(await listed(), "Forgotten (1999)")
  const before = await lstat(join(item.path, "Forgotten (1999).mkv"))

  const answer = await remove(item)
  expect(answer.body).toMatchObject({ removed: [{ name: "Forgotten (1999)", path: item.path }], skipped: [] })
  expect(await exists(item.path)).toBe(false)

  const waiting = await binned("Forgotten (1999)")
  expect(waiting).toMatchObject({ from: "untracked", kind: "folder", path: item.path, files: 2 })
  const day = new Date().toISOString().slice(0, 10)
  const inBin = join(local, ".doctarr-recycle", day, "Forgotten (1999)")
  // The same file, moved: nothing was copied.
  expect((await lstat(join(inBin, "Forgotten (1999).mkv"))).ino).toBe(before.ino)
  // Out of the library, it is no longer something to list.
  expect((await listed()).map((entry) => entry.name)).not.toContain("Forgotten (1999)")

  const back = await api<BinResult>("/recyclebin/restore", "POST", { items: [{ from: "untracked", id: waiting.id }] })
  expect(back.body).toEqual({ done: 1, failed: [] })
  expect(await readFile(join(item.path, "Forgotten (1999).mkv"), "utf8")).toBe("the film Forgotten (1999)")
  expect(await exists(join(item.path, "Subs", "english.srt"))).toBe(true)
  expect((await bin()).items).toEqual([])
  // The emptied bin folder is tidied away.
  expect(await exists(join(local, ".doctarr-recycle"))).toBe(false)
  expect((await listed()).map((entry) => entry.name)).toContain("Forgotten (1999)")
})

test("only what is still on the list, unchanged, is moved", async () => {
  const items = await listed()
  const lost = pick(items, "Lost (1998)")
  const stale = pick(items, "Stale (1997)")

  // A tracked film, a path outside every library and a folder that changed after it was listed.
  await touch(join(stale.path, "added-later.mkv"), "new")
  const answer = await remove(
    { path: join(local, "Alpha (2001)"), size: 1, changedAt: 1 },
    { path: "/etc", size: 1, changedAt: 1 },
    { path: local, size: 1, changedAt: 1 },
    stale,
  )
  expect(answer.body.removed).toEqual([])
  expect(answer.body.skipped.map((entry) => entry.reason)).toEqual([
    "It is no longer on the untracked list",
    "It is no longer on the untracked list",
    "It is no longer on the untracked list",
    "It changed since it was listed. Look at it again first",
  ])
  expect(await exists(join(local, "Alpha (2001)", "Alpha (2001).mkv"))).toBe(true)
  expect(await exists(stale.path)).toBe(true)

  // The app picks the folder up between the list and the click.
  radarr.state.movies!.push({ folder: "/films/Lost (1998)", file: "/films/Lost (1998)/Lost (1998).mkv" })
  radarr.state.unmapped = radarr.state.unmapped!.filter((path) => path !== "/films/Lost (1998)")
  expect((await remove(lost)).body).toMatchObject({ removed: [], skipped: [{ name: "Lost (1998)", reason: "It is no longer on the untracked list" }] })
  expect(await exists(lost.path)).toBe(true)

  // With the app silent there is no telling what it tracks, so nothing moves.
  const gone = pick(items, "Gone (1996)")
  radarr.state.broken = () => new Response("down", { status: 502 })
  const refused = await api<{ message: string }>("/untracked/remove", "POST", { items: [gone] })
  expect(refused.status).toBe(409)
  expect(refused.body.message).toContain("Nothing is listed until it answers")
  expect(await exists(gone.path)).toBe(true)
  radarr.state.broken = undefined
})

test("a single extra video can be removed, and it isn't put back over something else", async () => {
  const extra = pick(await listed(), "Alpha.2001.older.mkv")
  expect((await remove(extra)).body.removed).toHaveLength(1)
  expect(await exists(extra.path)).toBe(false)
  expect(await exists(join(local, "Alpha (2001)", "Alpha (2001).mkv"))).toBe(true)

  await touch(extra.path, "something new with the same name")
  const waiting = await binned("Alpha.2001.older.mkv")
  const back = await api<BinResult>("/recyclebin/restore", "POST", { items: [{ from: "untracked", id: waiting.id }] })
  expect(back.body).toMatchObject({ done: 0, failed: [{ id: waiting.id, reason: expect.stringContaining("Something else is at") }] })
  expect(await readFile(extra.path, "utf8")).toBe("something new with the same name")
  expect((await bin()).items.map((item) => item.name)).toContain("Alpha.2001.older.mkv")
})

test("a forgotten download goes to the download folder's own bin", async () => {
  const downloads = join(home, "complete")
  await touch(join(downloads, "Never.Imported.2019", "never.imported.mkv"), "a download")
  await api("/config", "PUT", { downloadFolders: [downloads] })

  const item = pick(await listed(), "Never.Imported.2019")
  expect(item).toMatchObject({ from: "downloads", root: downloads })
  expect((await remove(item)).body.removed).toHaveLength(1)
  const day = new Date().toISOString().slice(0, 10)
  expect(await readFile(join(downloads, ".doctarr-recycle", day, "Never.Imported.2019", "never.imported.mkv"), "utf8")).toBe("a download")
  // The bin is a hidden folder, so it is not listed as a download itself.
  expect((await listed()).filter((entry) => entry.from === "downloads")).toEqual([])

  const waiting = await binned("Never.Imported.2019")
  await api("/recyclebin/restore", "POST", { items: [{ from: "untracked", id: waiting.id }] })
  expect(await exists(item.path)).toBe(true)

  // One from a category folder keeps its place in the bin, and is put back even when that folder has gone since.
  await touch(join(downloads, "Films", "Sorted.Away.2020", "sorted.away.mkv"), "sorted")
  radarr.state.category = "films"
  const sorted = pick(await listed(), "Sorted.Away.2020")
  expect((await remove(sorted)).body.removed).toHaveLength(1)
  expect(await exists(join(downloads, ".doctarr-recycle", day, "Films", "Sorted.Away.2020", "sorted.away.mkv"))).toBe(true)
  await rm(join(downloads, "Films"), { recursive: true })
  const back = await api<BinResult>("/recyclebin/restore", "POST", { items: [{ from: "untracked", id: (await binned("Sorted.Away.2020")).id }] })
  expect(back.body).toEqual({ done: 1, failed: [] })
  expect(await readFile(join(downloads, "Films", "Sorted.Away.2020", "sorted.away.mkv"), "utf8")).toBe("sorted")
  radarr.state.category = undefined
  await api("/config", "PUT", { downloadFolders: [] })
})

test("deleting from the bin is for good, and old things are cleared by themselves", async () => {
  const items = await listed()
  await remove(pick(items, "Gone (1996)"), pick(items, "Old (1995)"))
  const gone = await binned("Gone (1996)")
  const old = await binned("Old (1995)")
  const day = new Date().toISOString().slice(0, 10)

  expect((await api<BinResult>("/recyclebin/delete", "POST", { items: [{ from: "untracked", id: gone.id }] })).body).toEqual({ done: 1, failed: [] })
  expect(await exists(join(local, ".doctarr-recycle", day, "Gone (1996)"))).toBe(false)
  expect((await api<BinResult>("/recyclebin/restore", "POST", { items: [{ from: "untracked", id: gone.id }] })).body.failed[0]!.reason).toBe("It is no longer in the Recycling Bin")

  // Fifteen days later the nightly clear-out takes the rest. A restart runs the same clear-out.
  doctarr.db.run("update removals set created_at = created_at - ? where id = ?", [15 * 24 * 60 * 60_000, old.id])
  // A move a crash cut short after the rename is kept, and one cut short before it is forgotten.
  const half = join(local, ".doctarr-recycle", day, "Half Moved (1990)")
  await touch(join(half, "Half Moved (1990).mkv"))
  await touch(join(local, "Never Moved (1991)", "Never Moved (1991).mkv"))
  const row = "insert into removals (path, bin_path, root, kind, size, files, status, created_at) values (?, ?, ?, 'folder', 1, 1, 'moving', ?)"
  doctarr.db.run(row, [join(local, "Half Moved (1990)"), half, local, Date.now()])
  doctarr.db.run(row, [join(local, "Never Moved (1991)"), join(local, ".doctarr-recycle", day, "Never Moved (1991)"), local, Date.now()])

  await doctarr.start()
  const names = (await bin()).items.map((item) => item.name)
  expect(names).toContain("Half Moved (1990)")
  expect(names).not.toContain("Never Moved (1991)")
  expect(names).not.toContain("Old (1995)")
  expect(await exists(join(local, ".doctarr-recycle", day, "Old (1995)"))).toBe(false)
  expect(await exists(join(local, "Never Moved (1991)", "Never Moved (1991).mkv"))).toBe(true)
  // Nothing but what is still waiting is left in the bin folder.
  expect((await readdir(join(local, ".doctarr-recycle", day))).sort()).toEqual(["Alpha (2001)", "Half Moved (1990)"])
})
