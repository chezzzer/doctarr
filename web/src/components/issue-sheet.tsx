import { CheckCircleIcon } from "@phosphor-icons/react"
import { useQuery } from "@tanstack/react-query"
import type { IssueDetail } from "@server/api/types.ts"
import { useState } from "react"
import { Link } from "react-router"
import { FixDialog } from "@/components/fix-dialog"
import { JobProgress } from "@/components/job-progress"
import { SeverityIcon } from "@/components/severity"
import { TrackDiff } from "@/components/track-diff"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import type { ApiError } from "@/lib/api"
import { about, bytes, runtime } from "@/lib/format"
import { issueQuery, jobQuery, queueQuery, useDevice, useRestore, useSetIssueStatus } from "@/lib/queries"

// Why the Fix button is not offered, in words. Nothing when it is.
function standing(issue: IssueDetail) {
  if (issue.job) return issue.job.status === "running" ? "A fix for this file is running now." : "A fix for this file is waiting in the queue."
  if (!issue.fixable) return "Doctarr has no automatic fix for this file."
  if (issue.blocked === "hardlinked") {
    return "This file is hardlinked, usually because a torrent client is still seeding it. Fixing it would break the link. You can allow that in Settings."
  }
  if (issue.mode === "report") return "This root folder is in report mode, so Doctarr changes nothing in it. Switch it to Ask before fixing in Settings."
}

function Body({ issue, onClose, onQueued }: { issue: IssueDetail; onClose: () => void; onQueued: (job: number) => void }) {
  const [confirming, setConfirming] = useState(false)
  const setStatus = useSetIssueStatus()
  const device = useDevice(issue.rootFolderId)
  const { data: queue } = useQuery(queueQuery)
  const running = queue?.find((job) => job.id === issue.job?.id && job.status === "running")
  const blocked = standing(issue)
  const ignored = issue.status === "ignored"

  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle className="pr-8 break-words">{issue.name}</SheetTitle>
        <SheetDescription className="font-mono text-[0.6875rem] break-all">{issue.folder}</SheetDescription>
        <p className="text-muted-foreground">
          {bytes(issue.size)}, {runtime(issue.duration)}
        </p>
      </SheetHeader>

      <div className="flex flex-1 flex-col gap-6 overflow-y-auto p-4">
        <section>
          <h3 className="flex items-start gap-2 text-sm font-medium">
            <SeverityIcon severity={issue.severity} className="mt-0.5" />
            {issue.title}
          </h3>
          <p className="mt-2 max-w-prose text-muted-foreground">{issue.detail}</p>
        </section>

        <section>
          <TrackDiff tracks={issue.tracks} device={device} />
        </section>

        {issue.summary && (
          <section>
            <h3 className="mb-1 font-medium">What the fix does</h3>
            <p className="max-w-prose text-muted-foreground">
              {issue.summary}
              {issue.estimate && ` Takes ${about(issue.estimate.seconds)}.`}
            </p>
          </section>
        )}

        {running ? (
          <div className="rounded-md bg-muted px-3 py-2.5">
            <JobProgress job={running} />
          </div>
        ) : (
          blocked && <p className="rounded-md bg-muted px-3 py-2.5">{blocked}</p>
        )}

        {!blocked && issue.failedJob && (
          <p className="rounded-md bg-destructive/10 px-3 py-2.5">
            The last fix for this file failed a check, so the file was left as it was.{" "}
            <Link to={`/activity?job=${issue.failedJob}`} className="font-medium underline underline-offset-4">
              See why
            </Link>
          </p>
        )}
      </div>

      <SheetFooter className="flex-row justify-between border-t">
        <Button
          variant="ghost"
          disabled={setStatus.isPending}
          onClick={() => setStatus.mutate({ id: issue.id, status: ignored ? "open" : "ignored" }, { onSuccess: () => !ignored && onClose() })}
        >
          {ignored ? "Stop ignoring" : "Ignore"}
        </Button>
        {issue.job ? (
          <Button variant="outline" nativeButton={false} render={<Link to={`/activity?job=${issue.job.id}`} />}>
            View in Activity
          </Button>
        ) : (
          issue.fixable && (
            <Button disabled={!!blocked} onClick={() => setConfirming(true)}>
              {issue.failedJob ? "Try the fix again" : "Fix this file"}
            </Button>
          )
        )}
      </SheetFooter>
      <FixDialog issue={issue} open={confirming} onOpenChange={setConfirming} onQueued={onQueued} />
    </>
  )
}

// What the sheet shows once its issue is gone: the fix that removed it, with the way back, or a plain note.
function Gone({ name, jobId, onClose }: { name?: string; jobId?: number; onClose: () => void }) {
  const { data: job } = useQuery({ ...jobQuery(jobId ?? 0), enabled: jobId !== undefined })
  const restore = useRestore()
  const fixed = job?.status === "done" && job.original !== "restored"

  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-start gap-2 pr-8 break-words">
          {fixed && <CheckCircleIcon weight="fill" className="mt-0.5 size-4 shrink-0 text-success" />}
          {fixed ? `Fixed ${job.name}` : name ? `${name} no longer has this issue` : "This issue is gone"}
        </SheetTitle>
        <SheetDescription>
          {fixed
            ? job.original === "kept"
              ? "Every check passed. You can undo it here or from Activity."
              : "Every check passed."
            : "It was fixed, or the file was changed or removed."}
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-wrap gap-2 px-4">
        {fixed && job.original === "kept" && (
          <Button variant="outline" disabled={restore.isPending} onClick={() => restore.mutate(job.id, { onSuccess: onClose })}>
            Undo
          </Button>
        )}
        <Button variant="outline" nativeButton={false} render={<Link to={jobId ? `/activity?job=${jobId}` : "/activity"} />}>
          {fixed ? "See the checks" : "See what happened"}
        </Button>
      </div>
    </>
  )
}

export function IssueSheet({ id, onClose }: { id?: number; onClose: () => void }) {
  const { data, error } = useQuery({ ...issueQuery(id ?? 0), enabled: id !== undefined, retry: false })
  const [started, setStarted] = useState<{ issue: number; job: number }>()
  // An issue stops existing the moment its fix lands or its file goes, often while this sheet is open on it.
  const gone = (error as ApiError | null)?.status === 404
  const fixJob = started?.issue === id ? started?.job : data?.job?.id

  return (
    <Sheet open={id !== undefined} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        {gone ? (
          <Gone name={data?.name} jobId={fixJob} onClose={onClose} />
        ) : data ? (
          <Body issue={data} onClose={onClose} onQueued={(job) => id !== undefined && setStarted({ issue: id, job })} />
        ) : (
          <SheetHeader>
            <SheetTitle>{error ? "This issue can't be loaded" : "Loading"}</SheetTitle>
            <SheetDescription>{error ? error.message : "Reading the file's tracks."}</SheetDescription>
            {!error && <Skeleton className="mt-4 h-40 w-full" />}
          </SheetHeader>
        )}
      </SheetContent>
    </Sheet>
  )
}
