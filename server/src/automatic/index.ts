import { statfs } from "node:fs/promises"
import { basename } from "node:path"
import type { Automatic, AutomaticRule, Hours, ServerEvent } from "../api/types.ts"
import { setSetting, setting, type Db } from "../db/index.ts"
import type { Bus } from "../events/index.ts"
import { fixableNow, Refused, type Jobs } from "../jobs/index.ts"
import { rules } from "../rules/index.ts"

// What is remembered about one rule. A rule fixes by itself only once `trustedAt` is set and nothing has paused it.
type Entry = {
  trustedAt?: number
  paused?: { at: number; reason: string }
  // Whether the wait for an OK has been announced, so it is said once and not at every look.
  asked?: boolean
  // Trial fixes up to this job don't count: the trial was started again after it.
  trialAfter?: number
  // Failures up to this job don't count: the rule was resumed after it.
  failAfter?: number
}
type Saved = { rules: Record<string, Entry>; short?: string }

type Candidate = { id: number; rule: string; path: string; size: number; fixed: string | null; rootId: number; root: string; folder: string; kind: string; summary: string }

type Deps = {
  db: Db
  bus: Bus
  jobs: Pick<Jobs, "fix">
  log: { error(message: unknown): void }
  // How many fixes of a rule wait for an OK before it is left to run by itself.
  trial?: number
  // How many automatic fixes may fail one after another before the rule is paused.
  failures?: number
  // The clock the hours are read against. Tests set their own.
  now?: () => Date
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
const clockOf = (at: Date) => `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`

// Whether a time of day is inside the hours. A window such as 22:00 to 06:00 runs past midnight.
export function within(hours: Hours | null, at: Date) {
  if (!hours) return true
  const time = at.getHours() * 60 + at.getMinutes()
  const [from, to] = [minutes(hours.from), minutes(hours.to)]
  return from < to ? time >= from && time < to : time >= from || time < to
}

// Only rules that come with a fix can run by themselves.
const fixing = rules.filter((rule) => rule.plan)

// Fixes in folders set to fix automatically. Three fixes of each rule wait for an OK first, and one fix is started at a time.
export function createAutomatic({ db, bus, jobs, log, trial = 3, failures = 3, now = () => new Date() }: Deps) {
  let started = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let minute: ReturnType<typeof setInterval> | undefined
  let working: Promise<void> = Promise.resolve()

  const load = () => setting<Saved>(db, "automatic", { rules: {} })
  const entry = (saved: Saved, rule: string) => (saved.rules[rule] ??= {})
  const lastJob = () => db.query<{ id: number | null }, []>("select max(id) as id from jobs").get()?.id ?? 0
  const on = () => !!db.query("select 1 from root_folders where mode = 'auto' limit 1").get()
  const hours = () => setting<Hours | null>(db, "automaticHours", null)

  // Everything a fix could start for in the automatic folders, smallest first. A file whose fix was put back is never taken again.
  const candidates = () =>
    db
      .query<Candidate, []>(
        `select i.id, i.rule, f.path, f.size, f.fixed, f.root_id as rootId, r.path as root, r.name as folder,
           json_extract(i.data, '$.plan.kind') as kind, json_extract(i.data, '$.summary') as summary
         from issues i join files f on f.id = i.file_id join root_folders r on r.id = f.root_id
         where ${fixableNow} and r.mode = 'auto'
           and not exists (select 1 from jobs j where j.path = f.path and j.original = 'restored' and j.size = f.size)
         order by f.size, i.id`,
      )
      .all()

  const trialJobs = (rule: string, after: number, where: string) =>
    db.query<{ n: number }, [string, number]>(`select count(*) as n from jobs where rule = ? and origin = 'trial' and id > ? and ${where}`).get(rule, after)!.n
  const passed = (rule: string, after = 0) => trialJobs(rule, after, "status = 'done' and (original is null or original != 'restored')")
  const inFlight = (rule: string, after = 0) => trialJobs(rule, after, "status in ('queued', 'running')")

  // A file this rule already fixed and that still has the problem would be fixed over and over.
  const again = (candidate: Candidate) => (candidate.fixed ? (JSON.parse(candidate.fixed) as string[]).includes(candidate.rule) : false)

  // The fixes of a rule on trial that are next in line and wait for an OK.
  function held(saved: Saved, rule: string, list: Candidate[]) {
    const known = saved.rules[rule]
    if (known?.trustedAt || known?.paused) return []
    const slots = Math.max(0, trial - passed(rule, known?.trialAfter) - inFlight(rule, known?.trialAfter))
    return list.filter((candidate) => candidate.rule === rule && !again(candidate)).slice(0, slots)
  }

  function pause(saved: Saved, rule: string, reason: string) {
    const known = entry(saved, rule)
    if (known.paused) return
    known.paused = { at: Date.now(), reason }
    known.asked = false
    const name = fixing.find((one) => one.id === rule)?.name ?? rule
    bus.record("warning", `Automatic fixing is paused. ${name}. ${reason}`)
  }

  // One look at where things stand: who has earned trust, who has to stop, what waits for an OK, and the next fix to start.
  async function look() {
    if (!started) return
    const saved = load()
    const before = JSON.stringify(saved)

    for (const rule of fixing) {
      const known = entry(saved, rule.id)
      if (!known.trustedAt && passed(rule.id, known.trialAfter) >= trial) {
        known.trustedAt = Date.now()
        known.asked = false
        bus.record("automatic", `Now fixed without asking, after ${trial} trial fixes. ${rule.name}.`)
      }
      if (known.paused) continue
      const last = db
        .query<{ status: string }, [string, number, number]>(
          "select status from jobs where rule = ? and origin is not null and status in ('done', 'failed') and id > ? order by id desc limit ?",
        )
        .all(rule.id, known.failAfter ?? 0, failures)
      if (last.length === failures && last.every((job) => job.status === "failed")) pause(saved, rule.id, `${failures} fixes in a row failed.`)
    }

    const list = on() ? candidates() : []
    for (const rule of fixing) {
      const known = entry(saved, rule.id)
      const waiting = held(saved, rule.id, list).length
      if (waiting && !known.asked) {
        bus.record("warning", `${waiting} ${waiting === 1 ? "fix waits" : "fixes wait"} for your OK. ${rule.name}.`)
      }
      known.asked = waiting > 0
    }

    // One fix at a time, never in front of fixes that someone asked for, and only inside the hours that were set.
    // A fix that is already running when the hours end is left to finish.
    const queued = !!db.query("select 1 from jobs where status in ('queued', 'running') limit 1").get()
    const free = new Map<string, number>()
    const short = new Set<string>()
    if (!queued && within(hours(), now())) {
      for (const candidate of list) {
        const known = entry(saved, candidate.rule)
        if (!known.trustedAt || known.paused) continue
        if (again(candidate)) {
          pause(saved, candidate.rule, `${basename(candidate.path)} was fixed and still has the problem.`)
          continue
        }
        if (candidate.kind === "rewrite") {
          if (!free.has(candidate.root)) {
            const space = await statfs(candidate.root).catch(() => undefined)
            free.set(candidate.root, space ? Number(space.bavail) * Number(space.bsize) : 0)
          }
          if (free.get(candidate.root)! < candidate.size * 1.1) {
            short.add(candidate.folder)
            continue
          }
        }
        try {
          jobs.fix(candidate.id, "auto")
          break
        } catch (error) {
          if (!(error instanceof Refused)) throw error
        }
      }
      // Said once when it starts, not every time a fix is passed over.
      const names = [...short].sort().join(", ")
      if (names && names !== saved.short) bus.record("warning", `Automatic fixing is waiting for free space in ${names}. Each fix needs room for a second copy of the file.`)
      saved.short = names || undefined
    }

    if (JSON.stringify(saved) !== before) {
      setSetting(db, "automatic", saved)
      bus.emit("automatic.changed", {})
    }
  }

  // Many things happen at once during a scan, so looks are gathered up and run one after another.
  function poke(ms = 1000) {
    if (!started || timer) return
    timer = setTimeout(() => {
      timer = undefined
      working = working.then(look).catch((error) => log.error(error))
    }, ms)
    timer.unref?.()
  }

  const stopListening = bus.subscribe((event: ServerEvent) => {
    if (event.type === "job.updated" && event.data.original === "restored") {
      const job = db.query<{ rule: string; origin: string | null; path: string }, [number]>("select rule, origin, path from jobs where id = ?").get(event.data.id)
      const saved = load()
      if (job?.origin && saved.rules[job.rule]?.trustedAt && !saved.rules[job.rule]?.paused) {
        pause(saved, job.rule, `You put back the original of ${basename(job.path)}.`)
        setSetting(db, "automatic", saved)
        bus.emit("automatic.changed", {})
      }
    }
    if (event.type === "issue.created" || event.type === "issue.changed" || event.type === "job.updated" || event.type === "rootfolder.changed") poke()
  })

  function known(rule: string) {
    const found = fixing.find((one) => one.id === rule)
    if (!found) throw new Refused("That rule has no fix to run by itself")
    return found
  }

  function change(rule: string, apply: (known: Entry) => void) {
    known(rule)
    const saved = load()
    apply(entry(saved, rule))
    setSetting(db, "automatic", saved)
    bus.emit("automatic.changed", {})
    poke(0)
  }

  return {
    status(): Automatic {
      const saved = load()
      const active = on()
      const list = active ? candidates() : []
      return {
        on: active,
        needed: trial,
        rules: fixing.map((rule): AutomaticRule => {
          const entryOf = saved.rules[rule.id] ?? {}
          const mine = list.filter((candidate) => candidate.rule === rule.id)
          return {
            rule: rule.id,
            name: rule.name,
            state: entryOf.paused ? "paused" : entryOf.trustedAt ? "trusted" : "trial",
            passed: Math.min(trial, passed(rule.id, entryOf.trialAfter)),
            running: inFlight(rule.id, entryOf.trialAfter),
            waiting: held(saved, rule.id, list).map((candidate) => ({
              issueId: candidate.id,
              rootFolderId: candidate.rootId,
              name: basename(candidate.path),
              folder: candidate.folder,
              size: candidate.size,
              kind: candidate.kind as "rewrite" | "flags",
              summary: candidate.summary,
            })),
            remaining: mine.length,
            reason: entryOf.paused?.reason,
            trustedAt: entryOf.trustedAt,
          }
        }),
        shortOfSpace: saved.short ? saved.short.split(", ") : [],
        hours: hours() && { ...hours()!, open: within(hours(), now()) },
        clock: clockOf(now()),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }
    },

    // Starts the trial fixes that were shown as waiting. Anything else in the list is left out.
    approve(rule: string, ids?: number[]) {
      known(rule)
      const saved = load()
      const entryOf = entry(saved, rule)
      if (entryOf.paused) throw new Refused("This rule is paused. Resume it first.")
      if (entryOf.trustedAt) throw new Refused("This rule already fixes by itself")
      const waiting = held(saved, rule, candidates())
      const chosen = ids ? waiting.filter((candidate) => ids.includes(candidate.id)) : waiting
      if (!chosen.length) throw new Refused("Nothing is waiting for an OK any more. Look again.")
      const queued: number[] = []
      for (const candidate of chosen) {
        try {
          queued.push(jobs.fix(candidate.id, "trial"))
        } catch (error) {
          if (!(error instanceof Refused)) throw error
        }
      }
      entryOf.asked = false
      setSetting(db, "automatic", saved)
      bus.emit("automatic.changed", {})
      return { queued }
    },

    // Lets a paused rule go on. Failures from before no longer count against it.
    resume: (rule: string) =>
      change(rule, (entryOf) => {
        delete entryOf.paused
        entryOf.failAfter = lastJob()
      }),

    // Takes a rule's trust away, so its next three fixes wait for an OK again.
    reset: (rule: string) =>
      change(rule, (entryOf) => {
        delete entryOf.trustedAt
        delete entryOf.paused
        entryOf.asked = false
        entryOf.trialAfter = lastJob()
        entryOf.failAfter = lastJob()
      }),

    // Called once the fixes left over from the last run are back in line, so a restart doesn't start one too many.
    start() {
      started = true
      // Nothing happens in a library at the minute the hours begin, so the clock is looked at once a minute while hours are set.
      minute = setInterval(() => hours() && poke(0), 60_000)
      minute.unref?.()
      poke(0)
    },
    poke,
    // Runs a look now and waits for it. For tests.
    settle() {
      clearTimeout(timer)
      timer = undefined
      working = working.then(look).catch((error) => log.error(error))
      return working
    },
    async stop() {
      started = false
      clearTimeout(timer)
      clearInterval(minute)
      stopListening()
      await working
    },
  }
}

export type AutomaticFixes = ReturnType<typeof createAutomatic>
