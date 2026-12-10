import { statfs } from "node:fs/promises"
import { basename, dirname, relative } from "node:path"
import { rootById, roots, setting, type Db, type JobRow, type RootRow } from "../db/index.ts"
import { failedFix, fixableNow, heldByMode, type Jobs } from "../jobs/index.ts"
import { canonical } from "../languages.ts"
import type { FixPlan } from "../pipeline/plan.ts"
import type { Probe } from "../probe/ffprobe.ts"
import { profileById } from "../profiles/index.ts"
import { rules } from "../rules/index.ts"
import type { Scanner } from "../scanner/index.ts"
import { tracks } from "./tracks.ts"
import type { Activity, Issue, IssueDetail, Job, JobDetail, Kind, Mode, Overview, RootFolder, Severity } from "./types.ts"

type Deps = { db: Db; scanner: Scanner; jobs: Jobs }

type IssueRecord = {
  id: number
  root_id: number
  path: string
  size: number
  rule: string
  severity: Severity
  title: string
  detail: string
  data: string
  fixable: number
  blocked: "hardlinked" | null
  status: "open" | "ignored"
  created_at: number
  probe: string | null
  job_id: number | null
  job_status: Job["status"] | null
  failed_job: number | null
}

const day = 86_400_000
const issueQuery = `select i.*, f.root_id, f.path, f.size, f.probe, j.id as job_id, j.status as job_status, ${failedFix} as failed_job
  from issues i join files f on f.id = i.file_id
  left join jobs j on j.id = (select max(id) from jobs where path = f.path and status in ('queued', 'running'))`

export function createViews({ db, scanner, jobs }: Deps) {
  async function rootFolder(row: RootRow): Promise<RootFolder> {
    const files = db
      .query<{ files: number; unreadable: number | null }, [number]>("select count(*) as files, sum(probe is null) as unreadable from files where root_id = ?")
      .get(row.id)!
    const counts = db
      .query<{ severity: Severity; n: number; fixable: number }, [number]>(
        `select i.severity, count(*) as n, sum(case when ${fixableNow} then 1 else 0 end) as fixable
         from issues i join files f on f.id = i.file_id join root_folders r on r.id = f.root_id
         where f.root_id = ? and i.status = 'open' group by i.severity`,
      )
      .all(row.id)
    const affected = db
      .query<{ n: number }, [number]>(
        "select count(distinct i.file_id) as n from issues i join files f on f.id = i.file_id where f.root_id = ? and i.status = 'open'",
      )
      .get(row.id)!.n
    const space = await statfs(row.path).catch(() => undefined)
    const issues = { error: 0, warning: 0, info: 0 }
    for (const count of counts) issues[count.severity] = count.n
    const unreadable = files.unreadable ?? 0
    return {
      id: row.id,
      path: row.path,
      name: row.name,
      kind: row.kind as Kind,
      profile: row.profile,
      mode: row.mode as Mode,
      language: canonical(row.language),
      accessible: !!space,
      files: files.files,
      healthy: files.files - affected - unreadable,
      unreadable,
      issues,
      fixable: counts.reduce((sum, count) => sum + count.fixable, 0),
      scan: scanner.scanning(row.id),
      scannedAt: row.scanned_at ?? undefined,
      freeSpace: space ? Number(space.bavail) * Number(space.bsize) : undefined,
      totalSpace: space ? Number(space.blocks) * Number(space.bsize) : undefined,
    }
  }

  async function overview(): Promise<Overview> {
    const perRule = db
      .query<{ rule: string; count: number; fixable: number; held: number }, []>(
        `select i.rule, count(*) as count, sum(case when ${fixableNow} then 1 else 0 end) as fixable,
           sum(case when ${heldByMode} then 1 else 0 end) as held
         from issues i join files f on f.id = i.file_id join root_folders r on r.id = f.root_id
         where i.status = 'open' group by i.rule`,
      )
      .all()
    const ready = db
      .query<{ size: number; kind: string }, []>(
        `select f.size, json_extract(i.data, '$.plan.kind') as kind from issues i
         join files f on f.id = i.file_id join root_folders r on r.id = f.root_id where ${fixableNow}`,
      )
      .all()
    // Originals that fixes left behind, and things removed from a library as untracked.
    const recycle = db
      .query<{ count: number; bytes: number | null }, []>(
        `select count(*) as count, sum(size) as bytes from (
           select size from jobs where status = 'done' and original = 'kept' and kind = 'rewrite'
           union all select size from removals where status = 'kept')`,
      )
      .get()!
    const rewrites = ready.filter((issue) => issue.kind === "rewrite")
    const bytes = rewrites.reduce((sum, issue) => sum + issue.size, 0)
    const seconds = ready.reduce((sum, issue) => sum + jobs.estimate(issue.size, issue.kind).seconds, 0)
    return {
      rootFolders: await Promise.all(roots(db).map(rootFolder)),
      rules: rules.map((rule) => {
        const found = perRule.find((row) => row.rule === rule.id)
        return {
          id: rule.id,
          name: rule.name,
          description: rule.description,
          severity: rule.severity,
          count: found?.count ?? 0,
          fixable: found?.fixable ?? 0,
          held: found?.held ?? 0,
        }
      }),
      fixable: { count: ready.length, bytes, seconds, measured: jobs.estimate(1, "rewrite").measured },
      held: perRule.reduce((sum, row) => sum + row.held, 0),
      recycle: { count: recycle.count, bytes: recycle.bytes ?? 0, days: setting(db, "recycleDays", 14) },
      fixed: db.query<{ n: number }, []>("select count(*) as n from jobs where status = 'done' and original != 'restored'").get()!.n,
    }
  }

  function issue(row: IssueRecord): Issue {
    const root = rootById(db, row.root_id)!
    return {
      id: row.id,
      rootFolderId: row.root_id,
      path: relative(root.path, row.path),
      name: basename(row.path),
      rule: row.rule,
      severity: row.severity,
      title: row.title,
      fixable: !!row.fixable,
      blocked: row.blocked ?? undefined,
      status: row.status,
      size: row.size,
      createdAt: row.created_at,
      job: row.job_id && row.job_status ? { id: row.job_id, status: row.job_status } : undefined,
      failedJob: row.failed_job ?? undefined,
    }
  }

  const issues = () =>
    db
      .query<IssueRecord, []>(`${issueQuery} order by case i.severity when 'error' then 0 when 'warning' then 1 else 2 end, f.path`)
      .all()
      .map(issue)

  function issueDetail(id: number): IssueDetail | undefined {
    const row = db.query<IssueRecord, [number]>(`${issueQuery} where i.id = ?`).get(id)
    if (!row?.probe) return
    const root = rootById(db, row.root_id)!
    const probe = JSON.parse(row.probe) as Probe
    const proposal = JSON.parse(row.data) as { plan?: FixPlan; summary?: string }
    return {
      ...issue(row),
      detail: row.detail,
      ruleName: rules.find((rule) => rule.id === row.rule)?.name ?? row.rule,
      summary: proposal.summary,
      kind: proposal.plan?.kind,
      folder: dirname(row.path),
      duration: probe.duration,
      mode: root.mode as Mode,
      tracks: tracks(probe, profileById(root.profile), proposal.plan),
      estimate: proposal.plan && { ...jobs.estimate(row.size, proposal.plan.kind), bytes: proposal.plan.kind === "rewrite" ? row.size : 0 },
      recycleDays: setting(db, "recycleDays", 14),
    }
  }

  function job(row: JobRow): Job {
    const root = row.root_id ? rootById(db, row.root_id) : undefined
    const kept = row.original === "kept" && row.finished_at
    return {
      id: row.id,
      rootFolderId: root?.id,
      path: root ? relative(root.path, row.path) : row.path,
      name: basename(row.path),
      rule: row.rule,
      title: row.title,
      summary: row.summary,
      kind: row.kind as Job["kind"],
      status: row.status as Job["status"],
      phase: (row.phase as Job["phase"]) ?? undefined,
      progress: row.progress,
      ...jobs.live(row.id),
      size: row.size ?? 0,
      error: row.error ?? undefined,
      origin: (row.origin as Job["origin"]) ?? undefined,
      original: (row.original as Job["original"]) ?? undefined,
      expiresAt: kept ? row.finished_at! + setting(db, "recycleDays", 14) * day : undefined,
      createdAt: row.created_at,
      startedAt: row.started_at ?? undefined,
      finishedAt: row.finished_at ?? undefined,
    }
  }

  const queue = () => db.query<JobRow, []>("select * from jobs where status in ('queued', 'running') order by status = 'running' desc, id").all().map(job)

  const history = (limit: number) =>
    db.query<JobRow, [number]>("select * from jobs where status not in ('queued', 'running') order by finished_at desc, id desc limit ?").all(limit).map(job)

  function jobDetail(id: number): JobDetail | undefined {
    const row = db.query<JobRow, [number]>("select * from jobs where id = ?").get(id)
    if (!row) return
    const root = row.root_id ? rootById(db, row.root_id) : undefined
    const before = row.before ? (JSON.parse(row.before) as Probe) : undefined
    const after = row.after ? (JSON.parse(row.after) as Probe) : undefined
    return {
      ...job(row),
      command: row.command ?? undefined,
      log: row.log ? JSON.parse(row.log) : [],
      checks: row.checks ? JSON.parse(row.checks) : [],
      tracks: before && tracks(before, profileById(root?.profile ?? "generic"), JSON.parse(row.plan), after),
      recyclePath: row.original === "kept" ? (row.recycle_path ?? undefined) : undefined,
    }
  }

  const activity = (limit: number) =>
    db
      .query<{ id: number; at: number; kind: Activity["kind"]; message: string; root_id: number | null; job_id: number | null }, [number]>(
        "select * from activity order by id desc limit ?",
      )
      .all(limit)
      .map((row): Activity => ({ id: row.id, at: row.at, kind: row.kind, message: row.message, rootFolderId: row.root_id ?? undefined, jobId: row.job_id ?? undefined }))

  return { rootFolder, overview, issues, issueDetail, queue, history, jobDetail, activity }
}

export type Views = ReturnType<typeof createViews>
