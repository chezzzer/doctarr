import { useQuery } from "@tanstack/react-query"
import type { Activity, Automatic, Overview as OverviewData, RootFolder, Severity } from "@server/api/types.ts"
import { useState } from "react"
import { Link } from "react-router"
import { TrialDialog } from "@/components/automatic"
import { FixAllDialog } from "@/components/fix-dialog"
import { Meter, Pip, type Tone } from "@/components/meter"
import { SeverityPip, severityTones } from "@/components/severity"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { about, ago, bytes, count } from "@/lib/format"
import { useNow } from "@/lib/now"
import { activityQuery, automaticQuery, overviewQuery, profilesQuery, queueQuery, useAutomaticAction } from "@/lib/queries"

const problems = (folder: RootFolder) => folder.files - folder.healthy

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// The one thing to do next, or the news that there is nothing to do.
function Headline({ overview, automatic }: { overview: OverviewData; automatic?: Automatic }) {
  const [confirming, setConfirming] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const act = useAutomaticAction()
  // In folders that fix automatically: a rule whose first fixes wait for an OK, a rule that stopped, and what is being fixed unasked.
  const rules = automatic?.on ? automatic.rules : []
  const trial = rules.find((rule) => rule.state === "trial" && rule.waiting.length > 0)
  const paused = rules.find((rule) => rule.state === "paused")
  const unasked = rules.filter((rule) => rule.state === "trusted").reduce((sum, rule) => sum + rule.remaining, 0)
  const folders = overview.rootFolders
  const files = folders.reduce((sum, folder) => sum + folder.files, 0)
  const withProblems = folders.reduce((sum, folder) => sum + problems(folder), 0)
  const scanning = folders.some((folder) => folder.scan)
  const { fixable, recycle, held } = overview
  const { data: queue = [] } = useQuery(queueQuery)

  let title: string
  let note: string | undefined
  let action: React.ReactNode

  if (trial) {
    const waiting = trial.waiting.length
    title = `${count(waiting, "fix", "fixes")} ${waiting === 1 ? "waits" : "wait"} for your OK`
    note = `${trial.name}. Nothing is fixed by itself before that.`
    action = (
      <Button size="lg" onClick={() => setReviewing(true)}>
        Review
      </Button>
    )
  } else if (paused) {
    title = "Automatic fixing is paused"
    note = `${paused.name}. ${paused.reason}`
    action = (
      <Button size="lg" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ rule: paused.rule, action: "resume" })}>
        Resume
      </Button>
    )
  } else if (unasked > 0 && unasked >= fixable.count) {
    // Outside the hours that were set nothing is started, so it doesn't say that files are being fixed.
    const hours = automatic?.hours
    const closed = hours && !hours.open
    title = closed ? `${count(unasked, "file")} will be fixed from ${hours.from}` : `Fixing ${count(unasked, "file")} by itself`
    note = closed ? `Automatic fixing runs ${hours.from} to ${hours.to}. Originals kept ${count(recycle.days, "day")}.` : `One at a time. Originals kept ${count(recycle.days, "day")}.`
    action = (
      <Button size="lg" variant="outline" nativeButton={false} render={<Link to="/activity" />}>
        Open Activity
      </Button>
    )
  } else if (fixable.count > 0) {
    title = `${count(fixable.count, "file")} can be fixed`
    note = `${sentence(about(fixable.seconds))}. Originals kept ${count(recycle.days, "day")}.`
    action = (
      <Button size="lg" onClick={() => setConfirming(true)}>
        Fix {count(fixable.count, "file")}
      </Button>
    )
  } else if (queue.length > 0) {
    title = `Fixing ${count(queue.length, "file")}`
    action = (
      <Button size="lg" variant="outline" nativeButton={false} render={<Link to="/activity" />}>
        Open Activity
      </Button>
    )
  } else if (held > 0) {
    title = `${count(held, "file")} could be fixed`
    note = held === 1 ? "Its folder is report only." : "Their folders are report only."
    action = (
      <Button size="lg" variant="outline" nativeButton={false} render={<Link to="/settings" />}>
        Open Settings
      </Button>
    )
  } else if (withProblems > 0) {
    title = `${count(withProblems, "file")} ${withProblems === 1 ? "needs" : "need"} a look`
    note = "No automatic fix for these."
    action = (
      <Button size="lg" variant="outline" nativeButton={false} render={<Link to="/issues" />}>
        See issues
      </Button>
    )
  } else if (scanning) {
    title = "Checking your library"
  } else if (files) {
    title = "Everything plays"
    note = `${count(files, "file")} checked.`
  } else {
    title = "No media files yet"
    note = "Files are checked as they arrive."
  }

  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {note && <p className="mt-1 text-muted-foreground">{note}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {fixable.count > 0 && <FixAllDialog overview={overview} open={confirming} onOpenChange={setConfirming} />}
      {trial && reviewing && <TrialDialog rule={trial} needed={automatic!.needed} onClose={() => setReviewing(false)} />}
    </header>
  )
}

const found: Record<Severity, (n: number) => string> = {
  error: (n) => `${n.toLocaleString()} won't play as is`,
  warning: (n) => `${n.toLocaleString()} worth fixing`,
  info: (n) => count(n, "note"),
}

// One root folder as a scale: ticks marked for each share of its files, green for the ones with nothing wrong.
// While a scan runs the scale shows the scan instead.
function Library({ folder }: { folder: RootFolder }) {
  const { data: profiles } = useQuery(profilesQuery)
  const device = profiles?.find((profile) => profile.id === folder.profile)?.name
  const issues = folder.issues.error + folder.issues.warning + folder.issues.info
  // Issues are counted one per problem and files one per file, so the affected files are split the way their issues divide.
  const affected = folder.files - folder.healthy - folder.unreadable
  const split = (severity: Severity) => (issues ? (affected * folder.issues[severity]) / issues : 0)
  const parts: { tone: Tone; count: number }[] = folder.scan
    ? [{ tone: "busy", count: folder.scan.done }]
    : [
        { tone: "good", count: folder.healthy },
        { tone: "note", count: split("info") + folder.unreadable },
        { tone: "warning", count: split("warning") },
        { tone: "bad", count: split("error") },
      ]
  const [done, total] = folder.scan ? [folder.scan.done, folder.scan.total] : [folder.healthy, folder.files]
  const what = folder.scan ? "checked" : "healthy"

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-8 gap-y-3 py-5 md:grid-cols-[10rem_minmax(0,1fr)_6rem]">
      <div className="min-w-0">
        <h2 className="truncate text-sm font-medium">{folder.name}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {device}
          {folder.mode === "report" && ", report only"}
          {folder.mode === "auto" && ", automatic"}
        </p>
      </div>
      <div className="col-span-2 row-start-2 min-w-0 md:col-span-1 md:row-start-auto">
        <Meter
          parts={parts}
          total={total}
          label={`${done.toLocaleString()} of ${count(total, "file")} ${what}`}
        />
        <p className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground empty:hidden">
          {folder.accessible ? (
            <>
              {(["error", "warning", "info"] as const).map(
                (severity) =>
                  folder.issues[severity] > 0 && (
                    <Link key={severity} to={`/issues?folder=${folder.id}&severity=${severity}`} className="inline-flex items-center gap-2 hover:text-foreground">
                      <Pip tone={severityTones[severity]} />
                      {found[severity](folder.issues[severity])}
                    </Link>
                  ),
              )}
              {folder.unreadable > 0 && (
                <span className="inline-flex items-center gap-2">
                  <Pip tone="note" />
                  {folder.unreadable.toLocaleString()} unreadable
                </span>
              )}
            </>
          ) : (
            <span className="inline-flex items-center gap-2 text-foreground">
              <Pip tone="warning" />
              Can't be reached. Nothing changes until it's back.
            </span>
          )}
        </p>
      </div>
      <p className="text-right">
        <span className="block text-xl leading-5 font-semibold tracking-tight tabular-nums">
          {done.toLocaleString()}
          {total > 0 && <span className="font-normal text-muted-foreground"> / {total.toLocaleString()}</span>}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{what}</span>
      </p>
    </li>
  )
}

const activityTones: Partial<Record<Activity["kind"], Tone>> = { fixed: "good", failed: "bad", warning: "warning" }

function Recent({ fixed }: { fixed: number }) {
  useNow()
  const { data } = useQuery(activityQuery)
  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xs font-medium text-muted-foreground">Recent</h2>
        {fixed > 0 && <span className="text-xs text-muted-foreground">{count(fixed, "file")} fixed so far</span>}
      </div>
      {!data && <Skeleton className="mt-3 h-24 w-full" />}
      {data?.length === 0 && <p className="mt-3 text-muted-foreground">Nothing yet.</p>}
      <ul className="mt-2 divide-y">
        {data?.slice(0, 7).map((entry) => {
          const body = (
            <>
              <Pip tone={activityTones[entry.kind]} />
              <span className="min-w-0 flex-1 truncate">{entry.message}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(entry.at)}</span>
            </>
          )
          return (
            <li key={entry.id}>
              {entry.jobId ? (
                <Link to={`/activity?job=${entry.jobId}`} className="flex items-center gap-3 py-2.5 hover:text-foreground focus-visible:underline focus-visible:outline-none">
                  {body}
                </Link>
              ) : (
                <div className="flex items-center gap-3 py-2.5">{body}</div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function Overview() {
  const { data: overview } = useQuery(overviewQuery)
  const { data: automatic } = useQuery(automaticQuery)

  if (!overview) {
    return (
      <div className="flex flex-col gap-10">
        <Skeleton className="h-16 w-96 max-w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }

  const { rules, recycle, fixed } = overview
  const seen = rules.filter((rule) => rule.count > 0)

  return (
    <div className="flex flex-col gap-8">
      <Headline overview={overview} automatic={automatic} />

      <ul className="divide-y border-y">
        {overview.rootFolders.map((folder) => (
          <Library key={folder.id} folder={folder} />
        ))}
      </ul>

      <div className="grid grid-cols-1 items-start gap-x-16 gap-y-8 lg:grid-cols-2">
        <div className="flex flex-col gap-8">
          {seen.length > 0 && (
            <section>
              <h2 className="text-xs font-medium text-muted-foreground">Problems</h2>
              <ul className="mt-2 divide-y">
                {seen.map((rule) => (
                  <li key={rule.id}>
                    <Link to={`/issues?rule=${rule.id}`} className="group flex items-center gap-3 py-2.5 focus-visible:outline-none">
                      <SeverityPip severity={rule.severity} />
                      <span className="min-w-0 flex-1 truncate group-hover:underline group-focus-visible:underline">{rule.name}</span>
                      {rule.fixable > 0 ? (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {rule.fixable === rule.count ? "all fixable" : `${rule.fixable.toLocaleString()} fixable`}
                        </span>
                      ) : (
                        rule.held > 0 && <span className="shrink-0 text-xs text-muted-foreground">report only</span>
                      )}
                      <span className="w-8 shrink-0 text-right font-medium tabular-nums">{rule.count.toLocaleString()}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h2 className="text-xs font-medium text-muted-foreground">Recycling Bin</h2>
            {recycle.count ? (
              <div className="mt-3 flex items-end justify-between gap-4">
                <p>
                  <span className="block text-xl font-semibold tracking-tight tabular-nums">{bytes(recycle.bytes)}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {count(recycle.count, "item")}, each cleared after {count(recycle.days, "day")}
                  </span>
                </p>
                <Button variant="outline" nativeButton={false} render={<Link to="/recyclebin" />}>
                  Open the bin
                </Button>
              </div>
            ) : (
              <p className="mt-3 text-muted-foreground">Empty. Originals and removed files wait here {count(recycle.days, "day")}.</p>
            )}
          </section>
        </div>

        <Recent fixed={fixed} />
      </div>
    </div>
  )
}
