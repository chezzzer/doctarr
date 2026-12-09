import { useQuery } from "@tanstack/react-query"
import type { Activity, Overview as OverviewData, RootFolder } from "@server/api/types.ts"
import {
  ArrowCounterClockwiseIcon,
  CheckCircleIcon,
  FolderIcon,
  MagnifyingGlassIcon,
  SealCheckIcon,
  WarningIcon,
  WrenchIcon,
  XCircleIcon,
} from "@phosphor-icons/react"
import { useState } from "react"
import { Link } from "react-router"
import { FixAllDialog } from "@/components/fix-dialog"
import { HealthRing } from "@/components/health-ring"
import { SeverityIcon } from "@/components/severity"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { about, ago, bytes, count } from "@/lib/format"
import { useNow } from "@/lib/now"
import { activityQuery, overviewQuery, profilesQuery, queueQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"

const problems = (folder: RootFolder) => folder.files - folder.healthy

// The one thing to do next, or the news that there is nothing to do.
function Headline({ overview }: { overview: OverviewData }) {
  const [confirming, setConfirming] = useState(false)
  const folders = overview.rootFolders
  const files = folders.reduce((sum, folder) => sum + folder.files, 0)
  const withProblems = folders.reduce((sum, folder) => sum + problems(folder), 0)
  const scanning = folders.some((folder) => folder.scan)
  const { fixable, recycle } = overview
  const { data: queue = [] } = useQuery(queueQuery)

  if (fixable.count > 0) {
    return (
      <Card className="bg-primary/5 ring-primary/25">
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight">{count(fixable.count, "file")} can be fixed</h2>
            <p className="mt-1 max-w-prose text-muted-foreground">
              Takes {about(fixable.seconds)}, one file at a time. Every original is kept for {recycle.days} days, so each fix can be undone.
            </p>
          </div>
          <Button size="lg" className="shrink-0" onClick={() => setConfirming(true)}>
            <WrenchIcon data-icon="inline-start" />
            Fix {count(fixable.count, "file")}
          </Button>
        </CardContent>
        <FixAllDialog overview={overview} open={confirming} onOpenChange={setConfirming} />
      </Card>
    )
  }

  if (queue.length > 0) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Fixing {count(queue.length, "file")}</h2>
            <p className="mt-1 max-w-prose text-muted-foreground">One at a time. Each new file is checked against its original before it is swapped in.</p>
          </div>
          <Button size="lg" variant="outline" className="shrink-0" nativeButton={false} render={<Link to="/activity" />}>
            Watch progress
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (withProblems > 0) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight">{count(withProblems, "file")} {withProblems === 1 ? "needs" : "need"} a look</h2>
            <p className="mt-1 max-w-prose text-muted-foreground">None of them can be fixed automatically right now. Open each one to see why.</p>
          </div>
          <Button size="lg" variant="outline" className="shrink-0" nativeButton={false} render={<Link to="/issues" />}>
            See issues
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardContent className="flex items-center gap-3">
        {scanning ? <MagnifyingGlassIcon className="size-6 shrink-0 text-primary dark:text-sidebar-primary" /> : <SealCheckIcon weight="fill" className="size-6 shrink-0 text-success" />}
        <div>
          <h2 className="text-base font-semibold tracking-tight">{scanning ? "Checking your library" : files ? "Everything plays" : "No media files yet"}</h2>
          <p className="mt-0.5 text-muted-foreground">
            {scanning
              ? "Problems show up here as they are found."
              : files
                ? `No problems in ${count(files, "file")}. New files are checked as they arrive.`
                : "Doctarr checks files as they arrive in your root folders."}
          </p>
        </div>
      </CardContent>
    </Card>
  )
}

function FolderCard({ folder }: { folder: RootFolder }) {
  useNow()
  const { data: profiles } = useQuery(profilesQuery)
  const device = profiles?.find((profile) => profile.id === folder.profile)?.name
  const share = folder.scan ? (folder.scan.total ? folder.scan.done / folder.scan.total : 0) : folder.files ? folder.healthy / folder.files : 0
  const percent = Math.floor(share * 100)
  const bad = problems(folder)

  return (
    <Card>
      <CardContent className="flex items-center gap-4">
        <HealthRing value={share} scanning={!!folder.scan}>
          <span className="text-lg leading-none font-semibold tabular-nums">{folder.files || folder.scan ? `${percent}%` : "–"}</span>
          <span className="mt-1 text-[0.625rem] text-muted-foreground">{folder.scan ? "scanned" : "healthy"}</span>
        </HealthRing>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-sm font-medium">{folder.name}</h3>
            {folder.mode === "report" && <Badge variant="outline">Report only</Badge>}
          </div>
          <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">{folder.path}</p>
          {folder.accessible ? (
            <>
              <p className="mt-2">
                {folder.scan
                  ? `Checked ${folder.scan.done.toLocaleString()} of ${count(folder.scan.total, "file")}`
                  : bad
                    ? `${count(bad, "file")} of ${folder.files.toLocaleString()} with problems`
                    : count(folder.files, "file")}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                {(["error", "warning", "info"] as const).map(
                  (severity) =>
                    folder.issues[severity] > 0 && (
                      <Link key={severity} to={`/issues?folder=${folder.id}&severity=${severity}`} className="inline-flex items-center gap-1 hover:text-foreground">
                        <SeverityIcon severity={severity} className="size-3.5" />
                        <span className="tabular-nums">{folder.issues[severity].toLocaleString()}</span>
                      </Link>
                    ),
                )}
                {folder.unreadable > 0 && <span>{count(folder.unreadable, "file")} unreadable</span>}
                <span>{[device, !folder.scan && folder.scannedAt && `checked ${ago(folder.scannedAt)}`].filter(Boolean).join(", ")}</span>
              </div>
            </>
          ) : (
            <p className="mt-2 flex items-start gap-1.5 text-warning">
              <WarningIcon weight="fill" className="mt-0.5 size-3.5 shrink-0" />
              This folder can't be reached. Nothing is changed until it is back.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

const activityIcons: Record<Activity["kind"], React.ReactNode> = {
  scan: <MagnifyingGlassIcon className="size-4 text-muted-foreground" />,
  fixed: <CheckCircleIcon weight="fill" className="size-4 text-success" />,
  failed: <XCircleIcon weight="fill" className="size-4 text-destructive" />,
  restored: <ArrowCounterClockwiseIcon className="size-4 text-muted-foreground" />,
  confirmed: <SealCheckIcon className="size-4 text-muted-foreground" />,
  folder: <FolderIcon className="size-4 text-muted-foreground" />,
  warning: <WarningIcon weight="fill" className="size-4 text-warning" />,
}

function Feed() {
  useNow()
  const { data } = useQuery(activityQuery)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
      </CardHeader>
      <CardContent>
        {!data && <Skeleton className="h-24 w-full" />}
        {data?.length === 0 && <p className="text-muted-foreground">Nothing has happened yet.</p>}
        <ul className="flex flex-col gap-3">
          {data?.map((entry) => {
            const body = (
              <>
                <span className="mt-0.5 shrink-0">{activityIcons[entry.kind]}</span>
                <span className="min-w-0 flex-1 break-words">{entry.message}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{ago(entry.at)}</span>
              </>
            )
            return (
              <li key={entry.id}>
                {entry.jobId ? (
                  <Link to={`/activity?job=${entry.jobId}`} className="flex items-start gap-2.5 rounded-sm hover:underline focus-visible:underline focus-visible:outline-none">
                    {body}
                  </Link>
                ) : (
                  <div className="flex items-start gap-2.5">{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}

export function Overview() {
  const { data: overview } = useQuery(overviewQuery)

  if (!overview) {
    return (
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        <Skeleton className="h-24 w-full" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      </div>
    )
  }

  const { rules, recycle, fixed } = overview
  const found = rules.filter((rule) => rule.count > 0)

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <Headline overview={overview} />

      <section className={cn("grid gap-4", overview.rootFolders.length > 1 && "md:grid-cols-2")}>
        {overview.rootFolders.map((folder) => (
          <FolderCard key={folder.id} folder={folder} />
        ))}
      </section>

      {found.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-medium">What was found</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {found.map((rule) => (
              <Link key={rule.id} to={`/issues?rule=${rule.id}`} className="group rounded-lg focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                <Card size="sm" className="h-full transition-colors group-hover:bg-muted/50">
                  <CardContent>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-2xl leading-none font-semibold tabular-nums">{rule.count.toLocaleString()}</span>
                      <SeverityIcon severity={rule.severity} />
                    </div>
                    <h3 className="mt-2 font-medium">{rule.name}</h3>
                    {rule.fixable > 0 && (
                      <p className="mt-0.5 text-muted-foreground">
                        {rule.fixable === rule.count ? "All can be fixed" : `${rule.fixable.toLocaleString()} can be fixed`}
                      </p>
                    )}
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="grid items-start gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Feed />
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Recycling Bin</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {recycle.count ? (
              <>
                <p>
                  <span className="text-2xl leading-none font-semibold tabular-nums">{bytes(recycle.bytes)}</span>
                </p>
                <p className="text-muted-foreground">
                  {count(recycle.count, "original")} kept in case a fix needs undoing. Each is cleared {recycle.days} days after its fix.
                </p>
                <Button variant="outline" className="mt-1 self-start" nativeButton={false} render={<Link to="/activity" />}>
                  Review fixes
                </Button>
              </>
            ) : (
              <p className="text-muted-foreground">Empty. When a file is fixed, its original waits here for {recycle.days} days.</p>
            )}
            {fixed > 0 && <p className="text-muted-foreground">{count(fixed, "file")} fixed so far.</p>}
          </CardContent>
        </Card>
      </section>
    </div>
  )
}
