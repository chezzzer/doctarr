import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router"
import { phaseOf, remaining } from "@/components/job-progress"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { count } from "@/lib/format"
import { queueQuery } from "@/lib/queries"

// The fix in flight, pinned to the bottom of every page.
export function RunningJob() {
  const { data: queue = [] } = useQuery(queueQuery)
  const job = queue.find((candidate) => candidate.status === "running")
  if (!job) return null
  const waiting = queue.length - 1
  const percent = Math.round(job.progress * 100)

  return (
    <Link
      to={`/activity?job=${job.id}`}
      className="sticky bottom-0 z-10 block border-t bg-background/95 px-4 py-2.5 backdrop-blur hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
    >
      <div className="flex items-center gap-3">
        <Spinner className="size-4 shrink-0 text-primary dark:text-sidebar-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate font-medium">Fixing {job.name}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {percent}%{remaining(job) && <span className="hidden sm:inline">, {remaining(job)}</span>}
            </span>
          </div>
          <Progress value={percent} className="mt-1.5" aria-label={`Fixing ${job.name}`} />
          <div className="mt-1 flex justify-between gap-3 text-muted-foreground">
            <span className="truncate">{phaseOf(job)}</span>
            {waiting > 0 && <span className="shrink-0">{count(waiting, "more")} waiting</span>}
          </div>
        </div>
      </div>
    </Link>
  )
}
