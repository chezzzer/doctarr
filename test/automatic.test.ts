import { afterAll, beforeAll, expect, test } from "bun:test"
import { copyFile, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Activity, Automatic, Issue, Job, Overview } from "../server/src/api/types.ts"
import { createApp, type App } from "../server/src/app.ts"
import { createAutomatic, within } from "../server/src/automatic/index.ts"
import { loadConfig } from "../server/src/config.ts"
import { openDb, setSetting, type Db } from "../server/src/db/index.ts"
import { createBus } from "../server/src/events/index.ts"
import { probe } from "../server/src/probe/ffprobe.ts"
import { age, cleanup, fixture, scratch } from "./fixtures.ts"

const home = join(scratch, `automatic-${crypto.randomUUID().slice(0, 8)}`)
const movies = join(home, "movies")
const rule = "audio-first-track-incompatible"
const film = (name: string) => join(movies, name, `${name}.mkv`)

let doctarr: App
let base: string
let source: string

async function api<T>(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "x-api-key": doctarr.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, body: (response.status === 204 ? undefined : await response.json()) as T }
}

async function until<T>(read: () => Promise<T | undefined | false>, seconds = 90) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await Bun.sleep(200)
  }
  throw new Error("Timed out waiting")
}

async function place(path: string) {
  await mkdir(dirname(path), { recursive: true })
  await copyFile(source, path)
  await age(path)
}

const state = async () => (await api<Automatic>("/automatic")).body.rules.find((one) => one.rule === rule)!
const issues = async () => (await api<Issue[]>("/issue")).body
const history = async () => (await api<Job[]>("/history")).body
const activity = async () => (await api<Activity[]>("/activity?limit=100")).body
const fixedOn = (path: string) => doctarr.db.query<{ fixed: string | null }, [string]>("select fixed from files where path = ?").get(path)!.fixed
const firstAudio = async (path: string) => (await probe(path)).streams.find((stream) => stream.type === "audio")!.codec
// Runs a look now, then waits for whatever it started.
const settled = async () => {
  await doctarr.automatic.settle()
  await doctarr.jobs.idle()
  await doctarr.automatic.settle()
}

beforeAll(async () => {
  // A TrueHD track in front of one the TV plays, so the fix only has to put them in the other order.
  source = await fixture("app-truehd-eac3", [{ codec: "truehd", default: true }, { codec: "eac3" }])
  for (const name of ["Film A (2001)", "Film B (2002)", "Film C (2003)", "Film D (2004)", "Film E (2005)"]) await place(film(name))
  const config = loadConfig({ CONFIG_DIR: join(home, "config"), PORT: "0", SETTLE_SECONDS: "2", WEB_DIR: join(home, "no-web") })
  doctarr = await createApp({ ...config, log: false, watch: false })
  base = (await doctarr.start()).replace("0.0.0.0", "127.0.0.1")
})

afterAll(async () => {
  await doctarr?.stop()
  await cleanup(home)
})

test("an automatic folder starts nothing until its first three fixes have an OK", async () => {
  expect((await api("/rootfolder", "POST", { path: movies, kind: "movies", profile: "samsung-tizen", mode: "sometimes" })).status).toBe(400)
  expect((await api("/rootfolder", "POST", { path: movies, kind: "movies", profile: "samsung-tizen", mode: "auto" })).status).toBe(201)
  await until(async () => (await api<Overview>("/overview")).body.rootFolders[0]?.scannedAt)
  await settled()
  await settled()

  expect(await issues()).toHaveLength(5)
  expect(await history()).toEqual([])
  expect((await api<Job[]>("/queue")).body).toEqual([])
  expect(await firstAudio(film("Film A (2001)"))).toBe("truehd")

  const waiting = await state()
  expect(waiting).toMatchObject({ state: "trial", passed: 0, running: 0, remaining: 5 })
  expect(waiting.waiting.map((fix) => fix.name)).toEqual(["Film A (2001).mkv", "Film B (2002).mkv", "Film C (2003).mkv"])
  expect(waiting.waiting[0]).toMatchObject({ folder: "Movies", kind: "rewrite" })

  // Said once, however often it is looked at.
  const said = (await activity()).filter((entry) => entry.kind === "warning")
  expect(said.map((entry) => entry.message)).toEqual(["3 fixes wait for your OK. First audio track can't be played."])
})

test("with an OK the three run, and after them the rule fixes the rest by itself", async () => {
  expect((await api("/automatic/no-such-rule/approve", "POST", {})).status).toBe(409)
  const waiting = (await state()).waiting
  // An OK is for the fixes that were shown, and nothing else.
  const two = await api<{ queued: number[] }>(`/automatic/${rule}/approve`, "POST", { ids: [waiting[0]!.issueId, waiting[1]!.issueId, 999_999] })
  expect(two.body.queued).toHaveLength(2)
  await settled()
  expect(await state()).toMatchObject({ state: "trial", passed: 2, running: 0 })
  expect((await state()).waiting.map((fix) => fix.name)).toEqual(["Film C (2003).mkv"])
  expect(await issues()).toHaveLength(3)

  expect((await api<{ queued: number[] }>(`/automatic/${rule}/approve`, "POST", {})).body.queued).toHaveLength(1)
  // The third makes the rule trusted, and the two that are left follow one at a time without anyone asking.
  await until(async () => (await issues()).length === 0 && (await api<Job[]>("/queue")).body.length === 0)
  await settled()

  const done = await history()
  expect(done.every((job) => job.status === "done")).toBe(true)
  expect(done.map((job) => job.origin).sort()).toEqual(["auto", "auto", "trial", "trial", "trial"])
  for (const name of ["Film A (2001)", "Film D (2004)", "Film E (2005)"]) expect(await firstAudio(film(name))).toBe("eac3")
  expect(await state()).toMatchObject({ state: "trusted", waiting: [], remaining: 0 })
  // Each file remembers what was fixed on it, which is what stops a fix that didn't take from being run again.
  expect(fixedOn(film("Film D (2004)"))).toBe(JSON.stringify([rule]))
  expect((await activity()).filter((entry) => entry.kind === "automatic").map((entry) => entry.message)).toEqual([
    "Now fixed without asking, after 3 trial fixes. First audio track can't be played.",
  ])
  expect((await api(`/automatic/${rule}/approve`, "POST", {})).status).toBe(409)
})

test("a new file in the folder is fixed by itself", async () => {
  await place(film("Film F (2006)"))
  await api("/command", "POST", { name: "RescanFolders" })
  await until(async () => (await history()).some((job) => job.name === "Film F (2006).mkv" && job.status === "done"))
  expect((await history()).find((job) => job.name === "Film F (2006).mkv")!.origin).toBe("auto")
  expect(await firstAudio(film("Film F (2006)"))).toBe("eac3")
})

test("putting an automatic fix back pauses the rule, and that file is left alone from then on", async () => {
  await settled()
  const unasked = (await history()).find((job) => job.name === "Film E (2005).mkv")!
  expect((await api("/recyclebin/restore", "POST", { items: [{ from: "fix", id: unasked.id }] })).status).toBe(200)
  await until(async () => (await issues()).some((issue) => issue.name === "Film E (2005).mkv"))
  await settled()

  expect(await state()).toMatchObject({ state: "paused", reason: "You put back the original of Film E (2005).mkv." })
  // The file is the original again, so nothing has been fixed on it.
  expect(fixedOn(film("Film E (2005)"))).toBeNull()
  expect((await api<Job[]>("/queue")).body).toEqual([])

  expect((await api(`/automatic/${rule}/resume`, "POST")).status).toBe(204)
  await settled()
  expect(await state()).toMatchObject({ state: "trusted", remaining: 0 })
  expect(await firstAudio(film("Film E (2005)"))).toBe("truehd")
  expect((await issues()).map((issue) => issue.name)).toEqual(["Film E (2005).mkv"])

  // Asking for it by name still works.
  const asked = await api<{ queued: number[] }>("/issue/fix", "POST", { ids: [(await issues())[0]!.id] })
  expect(asked.body.queued).toHaveLength(1)
  await until(async () => (await issues()).length === 0)
  expect((await history())[0]).toMatchObject({ name: "Film E (2005).mkv", status: "done" })
  expect((await history())[0]!.origin).toBeUndefined()
})

test("starting the trial again makes the next fixes wait for an OK", async () => {
  expect((await api(`/automatic/${rule}/reset`, "POST")).status).toBe(204)
  await place(film("Film G (2007)"))
  await api("/command", "POST", { name: "RescanFolders" })
  await until(async () => (await issues()).length === 1)
  await settled()
  expect(await state()).toMatchObject({ state: "trial", passed: 0 })
  expect((await state()).waiting.map((fix) => fix.name)).toEqual(["Film G (2007).mkv"])
  expect((await api<Job[]>("/queue")).body).toEqual([])
  expect(await firstAudio(film("Film G (2007)"))).toBe("truehd")
})

// The rest runs against a database alone, with fixes that are only written down.
function bench(name: string, now?: () => Date) {
  const db = openDb(join(home, `${name}.db`))
  const bus = createBus(db)
  const started: { id: number; origin?: string }[] = []
  const jobs = {
    fix(id: number, origin?: "trial" | "auto") {
      started.push({ id, origin })
      const issue = db.query<{ rule: string; path: string }, [number]>("select i.rule, f.path from issues i join files f on f.id = i.file_id where i.id = ?").get(id)!
      const { lastInsertRowid } = db.run(
        "insert into jobs (root_id, issue_id, path, rule, title, summary, kind, plan, status, size, origin, created_at) values (1, ?, ?, ?, '', '', 'flags', '{}', 'queued', 1, ?, 1)",
        [id, issue.path, issue.rule, origin ?? null],
      )
      return Number(lastInsertRowid)
    },
  }
  db.run("insert into root_folders (id, path, name, kind, profile, mode, language, created_at) values (1, ?, 'Movies', 'movies', 'generic', 'auto', 'eng', 1)", [home])
  const automatic = createAutomatic({ db, bus, jobs, log: console, now })
  automatic.start()
  const warnings = () => db.query<{ message: string }, []>("select message from activity where kind = 'warning' order by id").all().map((row) => row.message)
  return { db, bus, automatic, started, warnings, state: () => automatic.status().rules.find((one) => one.rule === rule)! }
}

function problem(db: Db, id: number, options: { size?: number; kind?: string; fixed?: string[]; root?: number } = {}) {
  db.run("insert into files (id, root_id, path, size, mtime, scanned_at, fixed) values (?, ?, ?, ?, 1, 1, ?)", [
    id,
    options.root ?? 1,
    `${home}/Bench ${id}.mkv`,
    options.size ?? id,
    options.fixed ? JSON.stringify(options.fixed) : null,
  ])
  db.run("insert into issues (id, file_id, rule, severity, title, detail, data, fixable, created_at) values (?, ?, ?, 'error', '', '', ?, 1, 1)", [
    id,
    id,
    rule,
    JSON.stringify({ plan: { kind: options.kind ?? "flags" }, summary: "Reorder" }),
  ])
}

const finish = (db: Db, status: string) => db.run("update jobs set status = ?, finished_at = 2 where status in ('queued', 'running')", [status])
const trust = (db: Db) => setSetting(db, "automatic", { rules: { [rule]: { trustedAt: 1 } } })

test("a restart in the middle of a trial doesn't start one fix too many", async () => {
  const { db, automatic, started, state } = bench("restart")
  for (const id of [1, 2, 3, 4, 5]) problem(db, id)
  automatic.approve(rule, [1, 2])
  db.run("update jobs set status = 'done' where issue_id = 1")
  db.run("update issues set status = 'ignored' where id = 1")
  // One finished and one is still in line, as after a shutdown. Only one more may wait for an OK.
  await automatic.settle()
  expect(state()).toMatchObject({ state: "trial", passed: 1, running: 1 })
  expect(state().waiting.map((fix) => fix.issueId)).toEqual([3])
  expect(started).toEqual([
    { id: 1, origin: "trial" },
    { id: 2, origin: "trial" },
  ])
  await automatic.stop()
  db.close()
})

test("one fix is started at a time, and none in a folder that only asks or reports", async () => {
  const { db, automatic, started } = bench("feeder")
  trust(db)
  db.run("insert into root_folders (id, path, name, kind, profile, mode, language, created_at) values (2, ?, 'TV', 'tv', 'generic', 'ask', 'eng', 1)", [`${home}/tv`])
  problem(db, 1, { root: 2 })
  problem(db, 2)
  problem(db, 3)
  await automatic.settle()
  await automatic.settle()
  expect(started).toEqual([{ id: 2, origin: "auto" }])
  finish(db, "done")
  db.run("update issues set status = 'ignored' where id = 2")
  await automatic.settle()
  expect(started.map((fix) => fix.id)).toEqual([2, 3])
  await automatic.stop()
  db.close()
})

test("a file that was fixed and still has the problem pauses the rule instead of being fixed again", async () => {
  const { db, automatic, started, state, warnings } = bench("loop")
  trust(db)
  problem(db, 1, { fixed: [rule] })
  problem(db, 2)
  await automatic.settle()
  await automatic.settle()
  expect(started).toEqual([])
  expect(state()).toMatchObject({ state: "paused", reason: "Bench 1.mkv was fixed and still has the problem." })
  expect(warnings()).toEqual(["Automatic fixing is paused. First audio track can't be played. Bench 1.mkv was fixed and still has the problem."])
  await automatic.stop()
  db.close()
})

test("three failures in a row pause the rule until it is resumed", async () => {
  const { db, automatic, started, state, warnings } = bench("failures")
  trust(db)
  for (const id of [1, 2, 3, 4, 5]) problem(db, id)
  for (const id of [1, 2, 3]) {
    await automatic.settle()
    expect(started.at(-1)!.id).toBe(id)
    finish(db, "failed")
    db.run("update issues set status = 'ignored' where id = ?", [id])
  }
  await automatic.settle()
  expect(started).toHaveLength(3)
  expect(state()).toMatchObject({ state: "paused", reason: "3 fixes in a row failed." })
  expect(warnings()).toHaveLength(1)

  automatic.resume(rule)
  await automatic.settle()
  expect(state().state).toBe("trusted")
  expect(started.map((fix) => fix.id)).toEqual([1, 2, 3, 4])
  await automatic.stop()
  db.close()
})

test("a fix that needs more room than the disk has waits, and says so once", async () => {
  const { db, automatic, started, warnings, state } = bench("space")
  trust(db)
  problem(db, 1, { kind: "rewrite", size: 1e18 })
  await automatic.settle()
  await automatic.settle()
  expect(started).toEqual([])
  expect(warnings()).toEqual(["Automatic fixing is waiting for free space in Movies. Each fix needs room for a second copy of the file."])
  expect(automatic.status().shortOfSpace).toEqual(["Movies"])
  expect(state().state).toBe("trusted")

  // A fix that changes the file in place needs no room, so it goes ahead.
  problem(db, 2)
  await automatic.settle()
  expect(started).toEqual([{ id: 2, origin: "auto" }])
  await automatic.stop()
  db.close()
})

test("with hours set, nothing is started unasked outside them, and a trial that has an OK still runs", async () => {
  const at = (clock: string) => new Date(`2026-03-04T${clock}:00`)
  expect([at("00:59"), at("01:00"), at("06:59"), at("07:00")].map((time) => within({ from: "01:00", to: "07:00" }, time))).toEqual([false, true, true, false])
  expect([at("21:59"), at("22:00"), at("03:00"), at("06:00")].map((time) => within({ from: "22:00", to: "06:00" }, time))).toEqual([false, true, true, false])
  expect(within(null, at("12:00"))).toBe(true)

  let clock = at("21:30")
  const { db, automatic, started } = bench("hours", () => clock)
  setSetting(db, "automaticHours", { from: "01:00", to: "07:00" })
  trust(db)
  problem(db, 1)
  problem(db, 2)
  await automatic.settle()
  expect(started).toEqual([])
  expect(automatic.status()).toMatchObject({ hours: { from: "01:00", to: "07:00", open: false }, clock: "21:30" })

  clock = at("01:00")
  await automatic.settle()
  expect(started).toEqual([{ id: 1, origin: "auto" }])
  expect(automatic.status().hours!.open).toBe(true)

  // The hours end while that fix is still running. It is not stopped, and the next one waits for the night after.
  clock = at("07:00")
  finish(db, "done")
  db.run("update issues set status = 'ignored' where id = 1")
  await automatic.settle()
  expect(started.map((fix) => fix.id)).toEqual([1])

  // A trial is started by a person, so the hours don't hold it back.
  automatic.reset(rule)
  await automatic.settle()
  expect(automatic.approve(rule).queued).toHaveLength(1)
  expect(started.at(-1)).toEqual({ id: 2, origin: "trial" })

  // With the hours cleared the feeder goes on at any time.
  finish(db, "done")
  db.run("update issues set status = 'ignored' where id = 2")
  setSetting(db, "automatic", { rules: { [rule]: { trustedAt: 1 } } })
  setSetting(db, "automaticHours", null)
  problem(db, 3)
  await automatic.settle()
  expect(started.at(-1)).toEqual({ id: 3, origin: "auto" })
  expect(automatic.status().hours).toBeNull()
  await automatic.stop()
  db.close()
})
