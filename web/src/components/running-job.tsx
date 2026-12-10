import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router"
import { JobMeter, phaseOf, remaining } from "@/components/job-progress"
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
      className="sticky bottom-(--bottom-bar) z-10 block border-t bg-background px-4 py-3 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none sm:px-8 md:px-10"
    >
      <div className="mx-auto w-full max-w-6xl">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate font-medium">Fixing {job.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {percent}%{remaining(job) && <span className="hidden sm:inline">, {remaining(job)}</span>}
          </span>
        </div>
        <JobMeter job={job} className="mt-2" />
        <div className="mt-1.5 flex justify-between gap-3 text-xs text-muted-foreground">
          <span className="truncate">{phaseOf(job)}</span>
          {waiting > 0 && <span className="shrink-0">{waiting.toLocaleString()} more waiting</span>}
        </div>
      </div>
    </Link>
  )
}
