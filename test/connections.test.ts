import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Connection, ConnectionCheck } from "../server/src/api/types.ts"
import { createApp, type App } from "../server/src/app.ts"
import { loadConfig } from "../server/src/config.ts"
import { arrSnapshot } from "../server/src/connections/arr.ts"
import { below, localPath } from "../server/src/connections/paths.ts"
import { stubArr } from "./arr-stub.ts"
import { cleanup, scratch } from "./fixtures.ts"

const home = join(scratch, `connections-${crypto.randomUUID().slice(0, 8)}`)
const movies = join(home, "movies")
const stubs: ReturnType<typeof stubArr>[] = []

let doctarr: App

async function api<T>(path: string, method = "GET", body?: unknown) {
  const response = await doctarr.app.inject({
    method: method as "GET",
    url: `/api/v1${path}`,
    headers: { "x-api-key": doctarr.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
    payload: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.statusCode, body: (response.statusCode === 204 ? undefined : response.json()) as T, text: response.body }
}

function stub(options: Parameters<typeof stubArr>[0]) {
  const made = stubArr(options)
  stubs.push(made)
  return made
}

async function touch(path: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, "x")
}

const films = ["Alpha (2001)", "Bravo (2002)", "Charlie (2003)", "Delta (2004)"]
const radarr = () =>
  stub({
    kind: "radarr",
    key: "radarr-secret-key",
    roots: ["/films"],
    movies: films.map((film) => ({ folder: `/films/${film}`, file: `/films/${film}/${film}.mkv` })),
  })

beforeAll(async () => {
  for (const film of films) await touch(join(movies, film, `${film}.mkv`))
  const config = loadConfig({ CONFIG_DIR: join(home, "config"), PORT: "0", WEB_DIR: join(home, "no-web") })
  doctarr = await createApp({ ...config, log: false, watch: false })
})

afterAll(async () => {
  for (const made of stubs) made.stop()
  await doctarr?.stop()
  await cleanup(home)
})

test("another app's paths are followed piece by piece, Windows ones too", () => {
  expect(below("/films", "/films/Alpha (2001)/Alpha.mkv")).toEqual(["Alpha (2001)", "Alpha.mkv"])
  expect(below("/films", "/filmsmore/Alpha/Alpha.mkv")).toBeUndefined()
  expect(below("/films", "/films")).toBeUndefined()
  expect(below("D:\\Films", "D:\\Films\\Alpha (2001)\\Alpha.mkv")).toEqual(["Alpha (2001)", "Alpha.mkv"])
  expect(localPath("D:\\Films\\", "/media/movies", "D:\\Films\\Alpha (2001)\\Alpha.mkv")).toBe("/media/movies/Alpha (2001)/Alpha.mkv")
})

test("a connection is tried before it is saved, and its key is never sent back", async () => {
  const app = radarr()
  const wrong = await api<{ message: string }>("/connection/test", "POST", { kind: "radarr", url: app.url, key: "not it" })
  expect(wrong).toMatchObject({ status: 400, body: { message: "Radarr turned the API key down" } })
  expect((await api("/connection", "POST", { kind: "radarr", url: app.url, key: "not it" })).status).toBe(400)
  expect((await api<Connection[]>("/connection")).body).toEqual([])

  const tried = await api<ConnectionCheck>("/connection/test", "POST", { kind: "radarr", url: `${app.url}/`, key: app.key })
  expect(tried.body).toMatchObject({ app: "Radarr", version: "9.9.9.1", titles: 4, files: 4 })

  const saved = await api<Connection>("/connection", "POST", { kind: "radarr", url: `${app.url}/`, key: app.key })
  expect(saved).toMatchObject({ status: 201, body: { kind: "radarr", name: "Radarr", url: app.url } })
  for (const answer of [saved.text, (await api("/connection")).text, (await api(`/connection/${saved.body.id}/check`)).text]) {
    expect(answer).not.toContain(app.key)
  }
  // The key travels in a header, never in the address.
  expect(app.requests.join(" ")).not.toContain(app.key)

  // An edit that sends no key keeps the saved one.
  const renamed = await api<Connection>(`/connection/${saved.body.id}`, "PUT", { name: "Films" })
  expect(renamed).toMatchObject({ status: 200, body: { name: "Films" } })
  expect((await api("/connection/test", "POST", { id: saved.body.id, kind: "radarr", url: app.url })).status).toBe(200)

  expect((await api(`/connection/${saved.body.id}`, "DELETE")).status).toBe(204)
  expect((await api<Connection[]>("/connection")).body).toEqual([])
})

test("the wrong app, a stranger and a dead address are each named", async () => {
  const sonarr = stub({ kind: "sonarr", roots: ["/shows"] })
  const message = async (url: string, key = "stub-key") => (await api<{ message: string }>("/connection/test", "POST", { kind: "radarr", url, key })).body.message

  expect(await message(sonarr.url)).toBe("That address is Sonarr, not Radarr")
  const page = stub({ kind: "radarr", roots: [], broken: () => new Response("<html>Welcome</html>", { headers: { "content-type": "text/html" } }) })
  expect(await message(page.url)).toContain("didn't answer like Radarr")
  const odd = stub({ kind: "radarr", roots: [], broken: () => Response.json({ appName: 7 }) })
  expect(await message(odd.url)).toContain("a form Doctarr doesn't know")
  const dead = stub({ kind: "radarr", roots: [] })
  dead.stop()
  expect(await message(dead.url)).toStartWith("Couldn't reach Radarr at http://127.0.0.1:")
  expect((await api<{ message: string }>("/connection/test", "POST", { kind: "radarr", url: "radarr:7878", key: "x" })).body.message).toContain("http://")
})

test("an app's folder is found under the root folder that holds its files", async () => {
  const added = await api<{ id: number }>("/rootfolder", "POST", { path: movies, kind: "movies", profile: "generic", mode: "report" })
  expect(added.status).toBe(201)
  const app = radarr()

  const check = await api<ConnectionCheck>("/connection/test", "POST", { kind: "radarr", url: app.url, key: app.key })
  expect(check.body.folders).toEqual([{ remote: "/films", tracked: 4, local: movies, found: 4, rootFolderId: added.body.id }])

  // One file missing in four is too many to call it the same folder.
  app.state.movies!.push({ folder: "/films/Echo (2005)", file: "/films/Echo (2005)/Echo (2005).mkv" })
  app.state.movies![0]!.file = "/films/Alpha (2001)/Renamed.mkv"
  const fewer = await api<ConnectionCheck>("/connection/test", "POST", { kind: "radarr", url: app.url, key: app.key })
  expect(fewer.body.folders).toEqual([{ remote: "/films", tracked: 5 }])
})

test("Sonarr's episode files are read show by show", async () => {
  const app = stub({
    kind: "sonarr",
    roots: ["/shows"],
    shows: [
      { folder: "/shows/One", files: ["/shows/One/Season 01/One - S01E01.mkv", "/shows/One/Season 01/One - S01E02.mkv"] },
      { folder: "/shows/Two", files: [] },
      { folder: "/shows/Three", files: ["/shows/Three/Season 02/Three - S02E01.mkv"] },
    ],
    unmapped: ["/shows/Left Behind"],
  })
  const taken = await arrSnapshot("sonarr", app)
  expect(taken.folders).toEqual(["/shows/One", "/shows/Two", "/shows/Three"])
  expect(taken.files).toHaveLength(3)
  expect(taken.roots).toEqual([{ path: "/shows", unmapped: ["/shows/Left Behind"] }])
})

test("a long queue is read to the end, and an app that doesn't list unmapped folders is noticed", async () => {
  const app = stub({ kind: "radarr", roots: ["/films"], queue: Array.from({ length: 450 }, (_, index) => ({ title: `Release.${index}`, outputPath: `/downloads/Release.${index}` })) })
  const taken = await arrSnapshot("radarr", app)
  expect(taken.queue).toHaveLength(450)
  expect(taken.queue[449]).toEqual({ title: "Release.449", path: "/downloads/Release.449" })
  expect(app.requests.filter((request) => request.startsWith("/api/v3/queue"))).toHaveLength(3)
  expect(taken.roots).toEqual([{ path: "/films", unmapped: undefined }])
})
