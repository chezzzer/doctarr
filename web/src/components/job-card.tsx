import { useQuery } from "@tanstack/react-query"
import type { Job } from "@server/api/types.ts"
import { ArrowCounterClockwiseIcon, CaretDownIcon, CheckCircleIcon, CheckIcon, ClockIcon, ProhibitIcon, XCircleIcon, XIcon } from "@phosphor-icons/react"
import { JobProgress } from "@/components/job-progress"
import { TrackDiff } from "@/components/track-diff"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { ago, bytes, until } from "@/lib/format"
import { useNow } from "@/lib/now"
import { jobQuery, useCancel, useConfirm, useDevice, useRestore } from "@/lib/queries"
import { cn } from "@/lib/utils"

function StatusIcon({ job }: { job: Job }) {
  if (job.status === "running") return <Spinner className="size-4 text-primary dark:text-sidebar-primary" />
  if (job.status === "queued") return <ClockIcon className="size-4 text-muted-foreground" />
  if (job.status === "failed") return <XCircleIcon weight="fill" className="size-4 text-destructive" />
  if (job.status === "cancelled") return <ProhibitIcon className="size-4 text-muted-foreground" />
  if (job.original === "restored") return <ArrowCounterClockwiseIcon className="size-4 text-muted-foreground" />
  return <CheckCircleIcon weight="fill" className="size-4 text-success" />
}

// One line on where the fix stands and what became of the original.
function standing(job: Job) {
  if (job.status === "queued") return "Waiting its turn"
  if (job.status === "running") return "Running now"
  if (job.status === "cancelled") return "Cancelled, nothing was changed"
  if (job.status === "failed") return "Failed, the original was not touched"
  if (job.original === "restored") return "Fixed, then the original was put back"
  if (job.original === "confirmed") return "Fixed and confirmed good"
  if (job.original === "expired") return "Fixed, the original has been cleared"
  if (job.kind === "flags") return job.expiresAt ? `Fixed, can be undone for ${until(job.expiresAt)}` : "Fixed"
  return job.expiresAt ? `Fixed, original kept for ${until(job.expiresAt)}` : "Fixed"
}

function Detail({ job }: { job: Job }) {
  const { data } = useQuery(jobQuery(job.id))
  const device = useDevice(job.rootFolderId)
  const restore = useRestore()
  const confirm = useConfirm()
  if (!data) return <Skeleton className="h-24 w-full" />

  return (
    <div className="flex flex-col gap-5">
      {data.error && <p className="rounded-md bg-destructive/10 px-3 py-2.5 text-destructive">{data.error}</p>}

      {data.checks.length > 0 && (
        <section>
          <h4 className="mb-2 font-medium">Checks before the swap</h4>
          <ul className="flex flex-col gap-1.5">
            {data.checks.map((check) => (
              <li key={check.id} className="flex items-start gap-2">
                {check.ok ? (
                  <CheckIcon weight="bold" className="mt-0.5 size-3.5 shrink-0 text-success" />
                ) : (
                  <XIcon weight="bold" className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                )}
                <span>
                  {check.label}
                  {!check.ok && check.detail && <span className="block text-destructive">{check.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.tracks && <TrackDiff tracks={data.tracks} device={device} titles={["Before", "After"]} />}

      {(data.command || data.log.length > 0) && (
        <Collapsible>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2" />}>
            <CaretDownIcon data-icon="inline-start" className="transition-transform in-data-panel-open:rotate-180" />
            Log
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="mt-2 max-h-72 overflow-auto rounded-md bg-muted p-3 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap break-all">
              {data.log.filter(Boolean).join("\n") || data.command}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      )}

      {data.original === "kept" && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={restore.isPending} onClick={() => restore.mutate(job.id)}>
            <ArrowCounterClockwiseIcon data-icon="inline-start" />
            Restore original
          </Button>
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="outline" />}>
              <CheckIcon data-icon="inline-start" />
              Confirm good
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Confirm this fix as good?</AlertDialogTitle>
                <AlertDialogDescription>
                  {data.kind === "rewrite"
                    ? `The kept original is deleted now, which frees ${bytes(data.size)}. After that the fix can't be undone.`
                    : "After this the flag change can no longer be undone from here."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep the original</AlertDialogCancel>
                <AlertDialogAction onClick={() => confirm.mutate(job.id)}>Confirm good</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {data.recyclePath && <code className="min-w-0 basis-full truncate font-mono text-[0.6875rem] text-muted-foreground">{data.recyclePath}</code>}
        </div>
      )}
    </div>
  )
}

type Props = { job: Job; open: boolean; onToggle: () => void }

export function JobCard({ job, open, onToggle }: Props) {
  useNow()
  const cancel = useCancel()
  const active = job.status === "queued" || job.status === "running"
  const when = job.finishedAt ?? job.startedAt ?? job.createdAt

  return (
    <li data-job={job.id} className={cn("scroll-mt-16 rounded-lg border bg-card", open && "ring-1 ring-ring/40")}>
      <div className="flex items-start gap-3 p-3">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline-none">
          <span className="mt-0.5">
            <StatusIcon job={job} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{job.name}</span>
            <span className="block text-muted-foreground">{job.summary}</span>
            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
              <span>{standing(job)}</span>
              {job.status === "failed" && <Badge variant="destructive">Failed</Badge>}
            </span>
          </span>
          <span className="hidden shrink-0 text-muted-foreground tabular-nums sm:block">{ago(when)}</span>
          <CaretDownIcon className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
        {active && (
          <Button variant="ghost" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate(job.id)}>
            Cancel
          </Button>
        )}
      </div>
      {job.status === "running" && (
        <div className="px-3 pb-3 pl-10">
          <JobProgress job={job} />
        </div>
      )}
      {open && (
        <div className="border-t p-3 sm:pl-10">
          <Detail job={job} />
        </div>
      )}
    </li>
  )
}
