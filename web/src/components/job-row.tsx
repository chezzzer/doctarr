import { useQuery } from "@tanstack/react-query"
import type { Job } from "@server/api/types.ts"
import { CaretDownIcon, CheckIcon, XIcon } from "@phosphor-icons/react"
import { JobProgress } from "@/components/job-progress"
import { Pip, type Tone } from "@/components/meter"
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
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { ago, bytes, until } from "@/lib/format"
import { useNow } from "@/lib/now"
import { jobQuery, useCancel, useConfirm, useDevice, useRestore } from "@/lib/queries"
import { cn } from "@/lib/utils"

// Lit for a fix that is in place, running or failed. Unlit for one that left the file as it was.
function tone(job: Job): Tone | undefined {
  if (job.status === "running") return "busy"
  if (job.status === "failed") return "bad"
  if (job.status === "done" && job.original !== "restored") return "good"
}

// One line on where the fix stands and what became of the original.
function standing(job: Job) {
  const said = state(job)
  return job.origin === "auto" ? `${said}, not asked for` : job.origin === "trial" ? `${said}, trial` : said
}

function state(job: Job) {
  if (job.status === "queued") return "Queued"
  if (job.status === "running") return "Running"
  if (job.status === "cancelled") return "Cancelled, nothing changed"
  if (job.status === "failed") return "Failed, file left as it was"
  if (job.original === "restored") return "Original restored"
  if (job.original === "confirmed") return "Fixed and confirmed"
  if (job.original === "expired") return "Fixed, original cleared"
  if (!job.expiresAt) return "Fixed"
  return job.kind === "flags" ? `Fixed, undo for ${until(job.expiresAt)}` : `Fixed, original kept ${until(job.expiresAt)}`
}

function Detail({ job }: { job: Job }) {
  const { data } = useQuery(jobQuery(job.id))
  const device = useDevice(job.rootFolderId)
  const restore = useRestore()
  const confirm = useConfirm()
  if (!data) return <Skeleton className="h-24 w-full" />

  return (
    <div className="flex max-w-xl flex-col gap-5">
      {data.error ? <p className="text-destructive">{data.error}</p> : <p className="text-muted-foreground">{data.summary}</p>}

      {data.original === "kept" && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={restore.isPending} onClick={() => restore.mutate(job.id)}>
            Restore original
          </Button>
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="outline" />}>Confirm good</AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Confirm this fix as good?</AlertDialogTitle>
                <AlertDialogDescription>
                  {data.kind === "rewrite"
                    ? `The original is deleted now, freeing ${bytes(data.size)}. The fix can't be undone after that.`
                    : "The flag change can't be undone after that."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{data.kind === "rewrite" ? "Keep the original" : "Cancel"}</AlertDialogCancel>
                <AlertDialogAction onClick={() => confirm.mutate(job.id)}>Confirm good</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {data.recyclePath && <code className="min-w-0 basis-full truncate font-mono text-[0.6875rem] text-muted-foreground">{data.recyclePath}</code>}
        </div>
      )}

      {data.tracks && <TrackDiff tracks={data.tracks} device={device} titles={["Before", "After"]} />}

      {data.checks.length > 0 && (
        <section>
          <h4 className="pb-1.5 text-xs font-medium">Checks</h4>
          <ul className="divide-y border-y">
            {data.checks.map((check) => (
              <li key={check.id} className="flex items-start gap-2.5 py-2">
                {check.ok ? (
                  <CheckIcon weight="bold" aria-label="Passed" className="mt-0.5 size-3 shrink-0 text-success" />
                ) : (
                  <XIcon weight="bold" aria-label="Failed" className="mt-0.5 size-3 shrink-0 text-destructive" />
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

      {(data.command || data.log.length > 0) && (
        <Collapsible>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2" />}>
            Log
            <CaretDownIcon data-icon="inline-end" className="transition-transform in-data-panel-open:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="mt-2 max-h-72 overflow-auto rounded-md bg-muted p-3 font-mono text-[0.6875rem] leading-relaxed break-all whitespace-pre-wrap">
              {data.log.filter(Boolean).join("\n") || data.command}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      )}

    </div>
  )
}

type Props = { job: Job; open: boolean; onToggle: () => void }

export function JobRow({ job, open, onToggle }: Props) {
  useNow()
  const cancel = useCancel()
  const active = job.status === "queued" || job.status === "running"
  const when = job.finishedAt ?? job.startedAt ?? job.createdAt

  return (
    <li data-job={job.id} className="scroll-mt-16">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-start gap-3 py-2.5 text-left focus-visible:outline-none sm:items-center"
        >
          <Pip tone={tone(job)} className="mt-0.5 sm:mt-0" />
          <span className="min-w-0 flex-1 sm:grid sm:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] sm:gap-6">
            <span className="block truncate font-medium">{job.name}</span>
            <span className="block truncate text-muted-foreground">{standing(job)}</span>
          </span>
          {!active && <span className="w-16 shrink-0 text-right text-muted-foreground tabular-nums">{ago(when)}</span>}
          <CaretDownIcon className={cn("size-3 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
        {active && (
          <Button variant="ghost" size="sm" className="w-16" disabled={cancel.isPending} onClick={() => cancel.mutate(job.id)}>
            Cancel
          </Button>
        )}
      </div>
      {job.status === "running" && (
        <div className="max-w-xl pb-3 pl-[0.9375rem]">
          <JobProgress job={job} />
        </div>
      )}
      {open && (
        <div className="pt-1 pb-6 pl-[0.9375rem]">
          <Detail job={job} />
        </div>
      )}
    </li>
  )
}
