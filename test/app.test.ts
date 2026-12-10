import { afterAll, beforeAll, expect, test } from "bun:test"
import { copyFile, mkdir, rm, utimes } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { BinResult, Issue, IssueDetail, JobDetail, Overview, RecycleBin, ServerEvent } from "../server/src/api/types.ts"
import { createApp, type App } from "../server/src/app.ts"
import { loadConfig } from "../server/src/config.ts"
import { probe } from "../server/src/probe/ffprobe.ts"
import { age, cleanup, fixture, scratch, sha256 } from "./fixtures.ts"

const home = join(scratch, `app-${crypto.randomUUID().slice(0, 8)}`)
const movies = join(home, "movies")
const lossless = join(movies, "Lossless (2020)", "Lossless (2020).mkv")
const events: ServerEvent[] = []

let doctarr: App
let base: string
let socket: WebSocket

async function api<T>(path: string, method = "GET", body?: unknown, key = doctarr.apiKey) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "x-api-key": key, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, body: (response.status === 204 ? undefined : await response.json()) as T }
}

async function until<T>(read: () => Promise<T | undefined | false>, seconds = 30) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await Bun.sleep(200)
  }
  throw new Error("Timed out waiting")
}

async function place(source: string, path: string, settled = true) {
  await mkdir(dirname(path), { recursive: true })
  await copyFile(source, path)
  if (settled) await age(path)
}

const issues = async () => (await api<Issue[]>("/issue")).body
const issueFor = async (name: string) => (await issues()).find((issue) => issue.name.startsWith(name))

beforeAll(async () => {
  await place(await fixture("app-truehd", [{ codec: "truehd", default: true }], { subtitles: true, chapters: true }), lossless)
  await place(await fixture("app-truehd-eac3", [{ codec: "truehd", default: true }, { codec: "eac3" }]), join(movies, "Reorder (2021)", "Reorder (2021).mkv"))
  await place(await fixture("app-ac3-truehd", [{ codec: "ac3", default: true }, { codec: "truehd" }]), join(movies, "Fine (2019)", "Fine (2019).mkv"))

  const config = loadConfig({ CONFIG_DIR: join(home, "config"), PORT: "0", SETTLE_SECONDS: "2", WEB_DIR: join(home, "no-web") })
  doctarr = await createApp({ ...config, log: false })
  base = (await doctarr.start()).replace("0.0.0.0", "127.0.0.1")

  socket = new WebSocket(`${base.replace("http", "ws")}/ws?apikey=${doctarr.apiKey}`)
  socket.onmessage = (message) => events.push(JSON.parse(String(message.data)))
  await until(async () => events.some((event) => event.type === "hello"))
})

afterAll(async () => {
  socket?.close()
  await doctarr?.stop()
  await cleanup(home)
})

test("ping is open and the API needs the key", async () => {
  expect(await (await fetch(`${base}/ping`)).json()).toEqual({ status: "OK" })
  expect((await api("/rootfolder", "GET", undefined, "wrong")).status).toBe(401)
  expect((await api("/system/status")).status).toBe(200)
})

test("a new root folder is scanned and its problems are listed", async () => {
  const added = await api("/rootfolder", "POST", { path: movies, kind: "movies", profile: "samsung-tizen", mode: "ask" })
  expect(added.status).toBe(201)
  expect((await api("/rootfolder", "POST", { path: join(movies, "Fine (2019)"), kind: "movies", profile: "generic", mode: "ask" })).status).toBe(409)

  const overview = await until(async () => {
    const { body } = await api<Overview>("/overview")
    return body.rootFolders[0]?.scannedAt ? body : undefined
  })
  expect(overview.rootFolders[0]).toMatchObject({ name: "Movies", files: 3, healthy: 1, fixable: 2, issues: { error: 2, warning: 0, info: 0 } })
  expect(overview.fixable.count).toBe(2)

  const found = await issues()
  expect(found.map((issue) => issue.name).sort()).toEqual(["Lossless (2020).mkv", "Reorder (2021).mkv"])
  expect(found.every((issue) => issue.rule === "audio-first-track-incompatible" && issue.fixable)).toBe(true)
  expect(events.some((event) => event.type === "scan.progress")).toBe(true)
  expect(events.filter((event) => event.type === "issue.created")).toHaveLength(2)
})

test("an issue shows what the fix would change", async () => {
  const add = (await api<IssueDetail>(`/issue/${(await issueFor("Lossless"))!.id}`)).body
  expect(add.tracks.before.map((track) => track.label)).toEqual(["MPEG-4 180p", "Dolby TrueHD 5.1", "SRT"])
  expect(add.tracks.after![1]).toMatchObject({ label: "Dolby Digital Plus 5.1", change: "added", default: true, playable: true })
  expect(add.tracks.after![2]).toMatchObject({ label: "Dolby TrueHD 5.1", default: false, playable: false })
  expect(add.estimate!.bytes).toBe(add.size)

  const reorder = (await api<IssueDetail>(`/issue/${(await issueFor("Reorder"))!.id}`)).body
  expect(reorder.tracks.after![1]).toMatchObject({ label: "Dolby Digital Plus 5.1", change: "moved" })
  expect(reorder.tracks.after![2]!.change).toBeUndefined()
})

test("a fix runs through the queue, reports live, and can be undone", async () => {
  const original = await sha256(lossless)
  const issue = (await issueFor("Lossless"))!
  const started = await api<{ queued: number[] }>("/issue/fix", "POST", { ids: [issue.id] })
  const [jobId] = started.body.queued
  expect(jobId).toBeDefined()
  expect((await api<{ skipped: unknown[] }>("/issue/fix", "POST", { ids: [issue.id] })).body.skipped).toHaveLength(1)

  const done = await until(async () => {
    const { body } = await api<JobDetail>(`/job/${jobId}`)
    return body.status === "done" || body.status === "failed" ? body : undefined
  }, 90)
  expect(done.error).toBeUndefined()
  expect(done.status).toBe("done")
  expect(done.original).toBe("kept")
  expect(done.checks.length).toBeGreaterThan(5)
  expect(done.checks.every((check) => check.ok)).toBe(true)
  expect(done.tracks!.after![1]).toMatchObject({ label: "Dolby Digital Plus 5.1", change: "added" })

  const mine = events.filter((event) => "id" in event.data && event.data.id === jobId).map((event) => event.type)
  for (const type of ["job.progress", "job.verified", "job.swapped"] as const) expect(mine).toContain(type)

  expect((await probe(lossless)).streams.filter((stream) => stream.type === "audio").map((stream) => stream.codec)).toEqual(["eac3", "truehd"])
  expect(await issueFor("Lossless")).toBeUndefined()
  expect((await api<Overview>("/overview")).body.recycle.count).toBe(1)

  // The original waits in the Recycling Bin, and is put back from there.
  const bin = await api<RecycleBin>("/recyclebin")
  expect(bin.body.items).toMatchObject([{ from: "fix", id: jobId, path: lossless, kind: "file" }])
  expect(bin.body.items[0]!.size).toBeGreaterThan(0)
  const restored = await api<BinResult>("/recyclebin/restore", "POST", { items: [{ from: "fix", id: jobId }] })
  expect(restored.body).toEqual({ done: 1, failed: [] })
  expect((await api<JobDetail>(`/job/${jobId}`)).body.original).toBe("restored")
  expect((await api<RecycleBin>("/recyclebin")).body.items).toEqual([])
  expect((await api<BinResult>("/recyclebin/delete", "POST", { items: [{ from: "fix", id: jobId }] })).body).toMatchObject({ done: 0, failed: [{ id: jobId, from: "fix" }] })
  expect(await sha256(lossless)).toBe(original)
  expect(await issueFor("Lossless")).toBeDefined()
  expect((await api(`/job/${jobId}/restore`, "POST")).status).toBe(409)
})

test("a root folder in report mode is never changed", async () => {
  const [root] = (await api<{ id: number }[]>("/rootfolder")).body
  await api(`/rootfolder/${root!.id}`, "PUT", { mode: "report" })
  const refused = await api<{ queued: number[]; skipped: { reason: string }[] }>("/issue/fix", "POST", { all: true })
  expect(refused.body.queued).toEqual([])
  const one = await api<{ skipped: { reason: string }[] }>("/issue/fix", "POST", { ids: [(await issueFor("Reorder"))!.id] })
  expect(one.body.skipped[0]!.reason).toContain("report mode")
  await api(`/rootfolder/${root!.id}`, "PUT", { language: "fra" })
  const changed = await api<{ mode: string; language: string }>(`/rootfolder/${root!.id}`, "PUT", { mode: "ask" })
  expect(changed.body).toMatchObject({ mode: "ask", language: "fra" })
  await api(`/rootfolder/${root!.id}`, "PUT", { language: "eng" })
})

test("the hours for automatic fixing are saved, cleared and checked", async () => {
  type Saved = { automaticHours: { from: string; to: string } | null }
  expect((await api<Saved>("/config")).body.automaticHours).toBeNull()
  const set = await api<Saved>("/config", "PUT", { automaticHours: { from: "22:00", to: "06:30" } })
  expect(set.body.automaticHours).toEqual({ from: "22:00", to: "06:30" })
  const status = (await api<{ hours: { from: string; open: boolean } | null; clock: string; timeZone: string }>("/automatic")).body
  expect(status.hours).toMatchObject({ from: "22:00" })
  expect(status.clock).toMatch(/^\d\d:\d\d$/)
  expect(status.timeZone).toBeTruthy()
  for (const wrong of [{ from: "25:00", to: "06:00" }, { from: "1am", to: "06:00" }, { from: "06:00", to: "06:00" }]) {
    expect((await api("/config", "PUT", { automaticHours: wrong })).status).toBe(400)
  }
  expect((await api<Saved>("/config", "PUT", { automaticHours: null })).body.automaticHours).toBeNull()
  expect((await api<{ hours: unknown }>("/automatic")).body.hours).toBeNull()
})

test("a language is listed by name and kept under one code", async () => {
  const listed = (await api<{ code: string; name: string; also: string[] }[]>("/language")).body
  expect(listed.find((language) => language.code === "fra")).toEqual({ code: "fra", name: "French", also: ["fr", "fre"] })
  expect(new Set(listed.map((language) => language.code)).size).toBe(listed.length)
  const every = listed.flatMap((language) => [language.code, ...language.also])
  expect(new Set(every).size).toBe(every.length)

  const [root] = (await api<{ id: number }[]>("/rootfolder")).body
  for (const [sent, kept] of [["fre", "fra"], ["DE", "deu"], ["tlh", "tlh"]]) {
    expect((await api<{ language: string }>(`/rootfolder/${root!.id}`, "PUT", { language: sent })).body.language).toBe(kept!)
  }
  expect((await api(`/rootfolder/${root!.id}`, "PUT", { language: "french" })).status).toBe(400)
  await api(`/rootfolder/${root!.id}`, "PUT", { language: "eng" })
})

test("report mode counts its fixes as held, not as fixable", async () => {
  const [root] = (await api<{ id: number }[]>("/rootfolder")).body
  const before = (await api<Overview>("/overview")).body
  await api(`/rootfolder/${root!.id}`, "PUT", { mode: "report" })
  const held = (await api<Overview>("/overview")).body
  await api(`/rootfolder/${root!.id}`, "PUT", { mode: "ask" })

  expect(before.held).toBe(0)
  expect(held.fixable.count).toBe(0)
  expect(held.held).toBe(before.fixable.count)
  expect(held.rules.find((rule) => rule.held > 0)?.fixable).toBe(0)
})

test("an ignored issue is left out of what can be fixed", async () => {
  const issue = (await issueFor("Reorder"))!
  await api(`/issue/${issue.id}`, "PUT", { status: "ignored" })
  expect((await api<Overview>("/overview")).body.fixable.count).toBe(1)
  await api(`/issue/${issue.id}`, "PUT", { status: "open" })
  expect((await api<Overview>("/overview")).body.fixable.count).toBe(2)
})

test("the watcher picks up a new file once it has stopped changing, and forgets it when it goes", async () => {
  const folder = join(movies, "New (2022)")
  await place(await fixture("app-dts", [{ codec: "dts" }]), join(folder, "New (2022).mkv"), false)
  const issue = await until(() => issueFor("New"))
  expect(issue.title).toContain("Samsung TVs")

  await rm(folder, { recursive: true })
  await until(async () => !(await issueFor("New")))
})

test("a file dated in the future is still checked", async () => {
  const folder = join(movies, "Future (2098)")
  const path = join(folder, "Future (2098).mkv")
  await place(await fixture("app-dts", [{ codec: "dts" }]), path, false)
  const then = new Date("2098-01-01T00:00:00Z")
  await utimes(path, then, then)

  const issue = await until(() => issueFor("Future"))
  expect(issue.title).toContain("Samsung TVs")

  await rm(folder, { recursive: true })
  await until(async () => !(await issueFor("Future")))
})

test("the dashboard is served under a URL base, with deep links and API errors kept apart", async () => {
  const web = join(home, "web")
  await mkdir(join(web, "assets"), { recursive: true })
  await Bun.write(join(web, "index.html"), '<html><head><base href="/" /></head><body>Doctarr</body></html>')
  await Bun.write(join(web, "assets", "app.js"), "console.log(1)")

  const config = loadConfig({ CONFIG_DIR: join(home, "config-based"), PORT: "0", WEB_DIR: web, URL_BASE: "doctarr/" })
  const based = await createApp({ ...config, log: false, watch: false })
  const origin = (await based.start()).replace("0.0.0.0", "127.0.0.1")
  const get = (path: string) => fetch(`${origin}${path}`, { redirect: "manual", headers: { "x-api-key": based.apiKey } })

  try {
    for (const path of ["/doctarr/", "/doctarr/issues", "/doctarr/activity?job=3"]) {
      const page = await get(path)
      expect(page.status).toBe(200)
      expect(page.headers.get("content-type")).toContain("text/html")
      expect(await page.text()).toContain('<base href="/doctarr/" />')
    }

    const asset = await get("/doctarr/assets/app.js")
    expect(asset.status).toBe(200)
    expect(asset.headers.get("cache-control")).toContain("immutable")

    expect((await get("/doctarr/ping")).status).toBe(200)
    expect((await get("/")).headers.get("location")).toBe("/doctarr/")

    const missing = await get("/doctarr/api/v1/nothing")
    expect(missing.status).toBe(404)
    expect(missing.headers.get("content-type")).toContain("application/json")

    // What a phone reads to put Doctarr on its home screen. It is fetched without the login, and every address in it
    // has to be relative, or it would point outside the URL base.
    const shipped = join(import.meta.dir, "../web/public")
    await copyFile(join(shipped, "manifest.webmanifest"), join(web, "manifest.webmanifest"))
    const manifest = await fetch(`${origin}/doctarr/manifest.webmanifest`)
    expect(manifest.status).toBe(200)
    expect(manifest.headers.get("content-type")).toContain("application/manifest+json")
    const app = (await manifest.json()) as { start_url: string; scope: string; display: string; icons: { src: string; sizes: string }[] }
    expect(app).toMatchObject({ start_url: ".", scope: ".", display: "standalone" })
    expect(app.icons.map((icon) => icon.sizes)).toEqual(["192x192", "512x512", "512x512"])
    for (const icon of app.icons) {
      expect(icon.src).not.toMatch(/^\/|:/)
      expect(await Bun.file(join(shipped, icon.src)).exists()).toBe(true)
    }
    const page = await Bun.file(join(import.meta.dir, "../web/index.html")).text()
    expect(page).toContain('<link rel="manifest" href="manifest.webmanifest" crossorigin="use-credentials" />')
    expect(page).toContain('<link rel="apple-touch-icon" href="apple-touch-icon.png" />')
  } finally {
    await based.stop()
  }
})
