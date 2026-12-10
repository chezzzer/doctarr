import { afterAll, expect, test } from "bun:test"
import { link, mkdir, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Untracked } from "../server/src/api/types.ts"
import { createApp } from "../server/src/app.ts"
import { loadConfig } from "../server/src/config.ts"
import type { Snapshot } from "../server/src/connections/arr.ts"
import { findUntracked, type Source } from "../server/src/untracked/index.ts"
import { stubArr } from "./arr-stub.ts"
import { cleanup, scratch } from "./fixtures.ts"

const home = join(scratch, `untracked-${crypto.randomUUID().slice(0, 8)}`)
const films = ["Alpha (2001)", "Bravo (2002)", "Charlie (2003)", "Delta (2004)"]

afterAll(() => cleanup(home))

async function touch(path: string, bytes = 10) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, "x".repeat(bytes))
}

// A library folder holding the four films, each in its own folder.
async function library(name: string, kept = films) {
  const local = join(home, name)
  for (const film of kept) await touch(join(local, film, `${film}.mkv`))
  return local
}

function radarr(roots: string[], extra: Partial<Snapshot> = {}, id = 1, name = "Radarr"): Source {
  const root = roots[0]!
  return {
    id,
    name,
    snapshot: {
      app: "Radarr",
      version: "9.9.9.1",
      roots: roots.map((path) => ({ path })),
      folders: films.map((film) => `${root}/${film}`),
      files: films.map((film) => `${root}/${film}/${film}.mkv`),
      sizes: [],
      queue: [],
      categories: [],
      ...extra,
    },
  }
}

const find = (sources: Source[], known: string[], minAgeMs = 0) => findUntracked({ sources, known, minAgeMs })
const names = (list: Untracked) => list.items.map((item) => (item.inside ? `${item.inside}/${item.name}` : item.name)).sort()

test("a folder that isn't proven to be the app's lists nothing", async () => {
  // Half the tracked files are here, so this might be a different library with some of the same titles.
  const local = await library("half", films.slice(0, 2))
  await touch(join(local, "Looks Forgotten (1999)", "Looks Forgotten (1999).mkv"))
  await touch(join(local, "stray.mkv"))

  const list = await find([radarr(["/films"])], [local])
  expect(list.items).toEqual([])
  expect(list.folders).toEqual([{ apps: [{ id: 1, name: "Radarr", remote: "/films" }], items: 0, recent: 0, held: 0, problem: expect.stringContaining("Not found in this container") }])

  // A folder with none of the files is no better.
  const other = join(home, "other")
  await touch(join(other, "Someone Else's (2010)", "Someone Else's (2010).mkv"))
  expect((await find([radarr(["/films"])], [other])).items).toEqual([])
})

test("what no app tracks is listed, and what belongs is left alone", async () => {
  const local = await library("movies")
  await touch(join(local, "Forgotten (1999)", "Forgotten (1999).mkv"), 400)
  await touch(join(local, "Forgotten (1999)", "Forgotten (1999).nfo"), 30)
  await touch(join(local, "Empty Leftover (2000)", "poster.jpg"), 5)
  await touch(join(local, "stray.mkv"), 200)
  await touch(join(local, "notes.txt"))
  // Things that sit beside a tracked film and are meant to.
  await touch(join(local, "Alpha (2001)", "Alpha (2001).en.srt"))
  await touch(join(local, "Alpha (2001)", "poster.jpg"))
  await touch(join(local, "Alpha (2001)", "Featurettes", "Making of.mkv"))
  await touch(join(local, "Alpha (2001)", "Alpha (2001)-trailer.mkv"))
  // A second copy the app doesn't know about.
  await touch(join(local, "Alpha (2001)", "Alpha.2001.720p.older.mkv"), 300)
  // The same file under another name is still the tracked file.
  await link(join(local, "Bravo (2002)", "Bravo (2002).mkv"), join(local, "Bravo (2002)", "bravo-hardlink.mkv"))
  // Doctarr's own folders, hidden folders and links out of the library.
  await touch(join(local, ".doctarr-recycle", "2026-01-01", "Old (1990)", "Old (1990).mkv"))
  await touch(join(local, "Charlie (2003)", ".doctarr-tmp", "Charlie (2003).mkv.partial"))
  await touch(join(local, "@eaDir", "thumb.mkv"))
  await symlink(join(local, "Forgotten (1999)"), join(local, "Linked (1999)"))

  const list = await find([radarr(["/films"])], [local])
  expect(names(list)).toEqual(["Alpha (2001)/Alpha.2001.720p.older.mkv", "Empty Leftover (2000)", "Forgotten (1999)", "stray.mkv"])
  expect(list.items[0]).toMatchObject({ path: join(local, "Forgotten (1999)"), root: local, kind: "folder", size: 430, files: 2, videos: 1 })
  expect(list.items.find((item) => item.name === "Empty Leftover (2000)")).toMatchObject({ kind: "folder", files: 1, videos: 0 })
  expect(list.folders).toEqual([{ path: local, apps: [{ id: 1, name: "Radarr", remote: "/films" }], items: 4, recent: 0, held: 0 }])
})

test("a title the app has no file for keeps its folder", async () => {
  const local = await library("nofile")
  await touch(join(local, "Echo (2005)", "Echo (2005).nfo"))
  await touch(join(local, "Collection", "Foxtrot (2006)", "poster.jpg"))
  const source = radarr(["/films"])
  source.snapshot.folders.push("/films/Echo (2005)", "/films/Collection/Foxtrot (2006)")
  expect((await find([source], [local])).items).toEqual([])

  // A video in it that the app doesn't know is still worth a look.
  await touch(join(local, "Echo (2005)", "echo.sample.mkv"))
  expect(names(await find([source], [local]))).toEqual(["Echo (2005)/echo.sample.mkv"])
})

test("anything new or still in a queue is left out", async () => {
  const local = await library("recent")
  await touch(join(local, "Just Arrived (2026)", "Just Arrived (2026).mkv"))
  await touch(join(local, "Still.Importing.2026.1080p", "movie.mkv"))

  const waiting = await find([radarr(["/films"])], [local], 60 * 60_000)
  expect(waiting.items).toEqual([])
  expect(waiting.folders[0]).toMatchObject({ items: 0, recent: 2 })

  const source = radarr(["/films"], { queue: [{ title: "Still.Importing.2026.1080p", path: "/downloads/Still.Importing.2026.1080p" }] })
  const list = await find([source], [local])
  expect(names(list)).toEqual(["Just Arrived (2026)"])
  expect(list.folders[0]).toMatchObject({ items: 1, recent: 1 })
})

test("a folder is listed only when the app calls it unmapped too", async () => {
  const local = await library("witness")
  await touch(join(local, "Agreed (1999)", "Agreed (1999).mkv"))
  await touch(join(local, "Disputed (1998)", "Disputed (1998).mkv"))
  await touch(join(local, "stray.mkv"))

  const source = radarr(["/films"])
  source.snapshot.roots = [{ path: "/films", unmapped: ["/films/Agreed (1999)"] }]
  const list = await find([source], [local])
  // The app has nothing to say about single files, so those don't need its word.
  expect(names(list)).toEqual(["Agreed (1999)", "stray.mkv"])
  expect(list.folders[0]).toMatchObject({ items: 2, held: 1 })

  source.snapshot.roots = [{ path: "/films", unmapped: [] }]
  expect(names(await find([source], [local]))).toEqual(["stray.mkv"])
})

test("two apps on one folder: tracked by either is tracked", async () => {
  const local = await library("shared")
  await touch(join(local, "Only In 4K (2020)", "Only In 4K (2020).mkv"))
  await touch(join(local, "Forgotten (1999)", "Forgotten (1999).mkv"))

  const main = radarr(["/films"])
  main.snapshot.roots = [{ path: "/films", unmapped: ["/films/Only In 4K (2020)", "/films/Forgotten (1999)"] }]
  const second = radarr(["/mnt/films"], {}, 2, "Radarr 4K")
  second.snapshot.folders.push("/mnt/films/Only In 4K (2020)")
  second.snapshot.files.push("/mnt/films/Only In 4K (2020)/Only In 4K (2020).mkv")
  second.snapshot.roots = [{ path: "/mnt/films", unmapped: ["/mnt/films/Forgotten (1999)"] }]

  const list = await find([main, second], [local])
  expect(names(list)).toEqual(["Forgotten (1999)"])
  expect(list.folders[0]!.apps.map((app) => app.name)).toEqual(["Radarr", "Radarr 4K"])

  // An app that keeps the folder and tracks nothing in it can't vouch for any of it.
  const blank: Source = { id: 3, name: "New Radarr", snapshot: { app: "Radarr", version: "9.9.9.1", roots: [{ path: "/films" }], folders: [], files: [], sizes: [], queue: [], categories: [] } }
  const silenced = await find([main, blank], [local])
  expect(silenced.items).toEqual([])
  expect(silenced.folders[0]!.problem).toContain("New Radarr keeps this folder too")
})

test("another app's folder inside a library is that app's", async () => {
  const local = await library("nested")
  for (const show of ["One", "Two"]) await touch(join(local, "anime", show, "Season 01", `${show} - S01E01.mkv`))
  await touch(join(local, "anime", "Lost Show", "Season 01", "Lost Show - S01E01.mkv"))
  const sonarr: Source = {
    id: 2,
    name: "Sonarr",
    snapshot: {
      app: "Sonarr",
      version: "9.9.9.1",
      roots: [{ path: "D:\\Anime" }],
      folders: ["D:\\Anime\\One", "D:\\Anime\\Two"],
      files: ["D:\\Anime\\One\\Season 01\\One - S01E01.mkv", "D:\\Anime\\Two\\Season 01\\Two - S01E01.mkv"],
      sizes: [],
      queue: [],
      categories: [],
    },
  }
  const list = await find([radarr(["/films"]), sonarr], [local, join(local, "anime")])
  expect(names(list)).toEqual(["Lost Show"])
  expect(list.items[0]).toMatchObject({ root: join(local, "anime") })
})

test("a download folder lists each download, and marks the ones that are only another name for a library file", async () => {
  const local = await library("with-downloads")
  const downloads = join(home, "with-downloads-complete")
  await touch(join(downloads, "Never.Imported.2019.1080p", "never.imported.mkv"), 500)
  await touch(join(downloads, "Never.Imported.2019.1080p", "never.imported.nfo"), 20)
  await touch(join(downloads, "loose.download.mkv"), 80)
  await touch(join(downloads, "leftover.par2"), 40)
  // A torrent still on disk whose file was hardlinked into the library.
  await mkdir(join(downloads, "Alpha.2001.1080p"), { recursive: true })
  await link(join(local, "Alpha (2001)", "Alpha (2001).mkv"), join(downloads, "Alpha.2001.1080p", "alpha.mkv"))
  await touch(join(downloads, "Being.Imported.2026.1080p", "movie.mkv"))
  await touch(join(downloads, ".incomplete", "half.mkv"))
  // A usenet download that was copied into the library and left behind: another file, the same size to the byte.
  await touch(join(local, "Bravo (2002)", "Bravo (2002).mkv"), 1024 * 1024 + 7)
  await touch(join(downloads, "Bravo.2002.1080p", "bravo.mkv"), 1024 * 1024 + 7)
  await touch(join(downloads, "Bravo.2002.1080p", "bravo.nfo"), 20)

  const source = radarr(["/films"], { queue: [{ title: "Being.Imported.2026.1080p", path: "/data/usenet/Being.Imported.2026.1080p" }] })
  const list = await findUntracked({ sources: [source], known: [local], downloads: [downloads], minAgeMs: 0 })
  const found = list.items.filter((item) => item.from === "downloads")
  expect(found.map((item) => item.name).sort()).toEqual(["Alpha.2001.1080p", "Bravo.2002.1080p", "Never.Imported.2019.1080p", "leftover.par2", "loose.download.mkv"])
  expect(found.find((item) => item.name === "Never.Imported.2019.1080p")).toMatchObject({ root: downloads, kind: "folder", size: 520, files: 2, videos: 1 })
  expect(found.find((item) => item.name === "Never.Imported.2019.1080p")!.copy).toBeUndefined()
  expect(found.find((item) => item.name === "Never.Imported.2019.1080p")!.imported).toBeUndefined()
  expect(found.find((item) => item.name === "Alpha.2001.1080p")).toMatchObject({ copy: true })
  expect(found.find((item) => item.name === "Alpha.2001.1080p")!.imported).toBeUndefined()
  expect(found.find((item) => item.name === "Bravo.2002.1080p")).toMatchObject({ imported: true })
  expect(found.find((item) => item.name === "Bravo.2002.1080p")!.copy).toBeUndefined()
  // A file as small as the others proves nothing by its size.
  expect(found.find((item) => item.name === "loose.download.mkv")!.imported).toBeUndefined()
  expect(list.folders.find((folder) => folder.downloads)).toEqual({ path: downloads, apps: [], downloads: true, items: 5, recent: 1, held: 0 })
  // The library is still judged on its own.
  expect(list.items.filter((item) => item.from === "library")).toEqual([])

  // With no app to ask, a folder that isn't there, or one inside a library, nothing is listed.
  const problems = async (sources: Source[], folders: string[]) =>
    (await findUntracked({ sources, known: [local], downloads: folders, minAgeMs: 0 })).folders.filter((folder) => folder.downloads).map((folder) => folder.problem)
  expect(await problems([], [downloads])).toEqual([expect.stringContaining("Connect Radarr or Sonarr first")])
  expect(await problems([source], [join(home, "nowhere"), join(local, "Alpha (2001)")])).toEqual([expect.stringContaining("Not found in this container"), expect.stringContaining("overlaps a library folder")])
  expect((await findUntracked({ sources: [], known: [local], downloads: [downloads], minAgeMs: 0 })).items).toEqual([])
})

test("a category folder in a download folder is opened, and nothing holding a queued download is listed", async () => {
  const local = await library("with-categories")
  const downloads = join(home, "with-categories-complete")
  await touch(join(downloads, "Series", "Old.Release.S01.1080p", "old.release.s01e01.mkv"), 300)
  await touch(join(downloads, "Series", "Being.Imported.S02.1080p", "being.imported.s02e01.mkv"), 200)
  await touch(join(downloads, "Movies", "Old.Film.2012.1080p", "old.film.mkv"), 100)
  await touch(join(downloads, "Software", "some.tool.iso"), 50)
  const find = (source: Source) => findUntracked({ sources: [source], known: [local], downloads: [downloads], minAgeMs: 0 })
  const names = (list: Untracked) => list.items.map((item) => item.name).sort()
  const queue = [{ title: "Being.Imported.S02.1080p" }]

  // The app says where its downloads go: that folder's downloads are listed one by one.
  const told = await find(radarr(["/films"], { categories: ["series"], queue }))
  expect(names(told)).toEqual(["Movies", "Old.Release.S01.1080p", "Software"])
  expect(told.items.find((item) => item.name === "Old.Release.S01.1080p")).toMatchObject({ root: downloads, path: join(downloads, "Series", "Old.Release.S01.1080p"), size: 300 })
  expect(told.folders.find((folder) => folder.downloads)).toMatchObject({ items: 3, recent: 1 })

  // A queued download's own folder says the same.
  const seen = await find(radarr(["/films"], { queue: [{ title: "Being Imported", path: "/data/usenet/Series/Being.Imported.S02.1080p" }] }))
  expect(names(seen)).toEqual(["Movies", "Old.Release.S01.1080p", "Software"])

  // With nothing to go by, the whole folder is one item, and it is left alone because of the queued download inside it.
  const untold = await find(radarr(["/films"], { queue }))
  expect(names(untold)).toEqual(["Movies", "Software"])
  expect(untold.folders.find((folder) => folder.downloads)).toMatchObject({ items: 2, recent: 1 })

  // A queued file inside a download counts as well, whatever its folder is called.
  const byFile = await find(radarr(["/films"], { queue: [{ title: "old.film" }] }))
  expect(names(byFile)).toEqual(["Series", "Software"])
})

test("a download is matched to the library by the sizes the app reports, with the library out of reach", async () => {
  const downloads = join(home, "sizes-complete")
  await touch(join(downloads, "Echo.2005.1080p", "echo.mkv"), 1024 * 1024 + 3)
  await touch(join(downloads, "Foxtrot.2006.1080p", "foxtrot.mkv"), 1024 * 1024 + 4)
  // Nothing of the app's library is mounted, so it can only speak for sizes.
  const source = radarr(["/not-mounted"], { sizes: [1024 * 1024 + 3] })
  const list = await findUntracked({ sources: [source], known: [], downloads: [downloads], minAgeMs: 0 })
  expect(list.items.map((item) => [item.name, item.imported])).toEqual([
    ["Foxtrot.2006.1080p", undefined],
    ["Echo.2005.1080p", true],
  ])
})

test("the list is read through the API, and one silent app empties it", async () => {
  const local = await library("api")
  await touch(join(local, "Forgotten (1999)", "Forgotten (1999).mkv"))
  const app = stubArr({
    kind: "radarr",
    roots: ["/films"],
    movies: films.map((film) => ({ folder: `/films/${film}`, file: `/films/${film}/${film}.mkv` })),
    unmapped: ["/films/Forgotten (1999)"],
  })
  const config = loadConfig({ CONFIG_DIR: join(home, "config"), PORT: "0", WEB_DIR: join(home, "no-web") })
  const doctarr = await createApp({ ...config, log: false, watch: false })
  const api = async <T>(path: string, method = "GET", body?: unknown) => {
    const response = await doctarr.app.inject({
      method: method as "GET",
      url: `/api/v1${path}`,
      headers: { "x-api-key": doctarr.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    })
    return response.json() as T
  }

  try {
    expect(await api<Untracked>("/untracked")).toMatchObject({ folders: [], items: [] })
    await api("/rootfolder", "POST", { path: local, kind: "movies", profile: "generic", mode: "report" })
    await api("/connection", "POST", { kind: "radarr", url: app.url, key: app.key })

    // The folder was made a moment ago, so by default it is too new to judge.
    expect(await api<Untracked>("/untracked")).toMatchObject({ items: [], folders: [{ path: local, recent: 1 }] })
    await api("/config", "PUT", { untrackedDays: 0 })
    expect(names(await api<Untracked>("/untracked"))).toEqual(["Forgotten (1999)"])

    // A download folder has to exist and can't sit in a root folder.
    const downloads = join(home, "api-complete")
    await touch(join(downloads, "Some.Download.2019", "some.download.mkv"))
    expect(await api<{ message: string }>("/config", "PUT", { downloadFolders: [join(local, "Alpha (2001)")] })).toMatchObject({ message: expect.stringContaining("overlaps the root folder") })
    expect(await api<{ message: string }>("/config", "PUT", { downloadFolders: [join(home, "nowhere")] })).toMatchObject({ message: expect.stringContaining("does not exist") })
    expect(await api("/config", "PUT", { downloadFolders: [downloads, `${downloads}/`] })).toMatchObject({ downloadFolders: [downloads] })
    expect(names(await api<Untracked>("/untracked"))).toEqual(["Forgotten (1999)", "Some.Download.2019"])

    // The app's download client sorts into a category folder, and the app has the size of a film it copied in.
    await touch(join(downloads, "Films", "Sorted.Download.2020", "sorted.download.mkv"), 1024 * 1024 + 9)
    app.state.category = "films"
    app.state.movies![0]!.size = 1024 * 1024 + 9
    const sorted = await api<Untracked>("/untracked?again=true")
    expect(names(sorted)).toEqual(["Forgotten (1999)", "Some.Download.2019", "Sorted.Download.2020"])
    expect(sorted.items.find((item) => item.name === "Sorted.Download.2020")).toMatchObject({ from: "downloads", imported: true })

    app.state.broken = () => new Response("down", { status: 502 })
    const silent = await api<Untracked>("/untracked?again=true")
    expect(silent.items).toEqual([])
    expect(silent.problem).toContain("Radarr answered with an error (502)")
  } finally {
    app.stop()
    await doctarr.stop()
  }
})
