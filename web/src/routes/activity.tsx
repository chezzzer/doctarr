import { useQuery } from "@tanstack/react-query"
import type { Job } from "@server/api/types.ts"
import { format, isToday, isYesterday } from "date-fns"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router"
import { JobRow } from "@/components/job-row"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { bytes, count } from "@/lib/format"
import { historyQuery, overviewQuery, queueQuery } from "@/lib/queries"

// A long queue is cut to its head, since "fix all" on a big library queues hundreds.
const queueShown = 6

const day = (at: number) => (isToday(at) ? "Today" : isYesterday(at) ? "Yesterday" : format(at, "EEEE d MMMM"))

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="pb-1.5 text-xs font-medium text-muted-foreground">{title}</h2>
      <ol className="divide-y border-y">{children}</ol>
    </section>
  )
}

export function Activity() {
  const { data: queue } = useQuery(queueQuery)
  const { data: history } = useQuery(historyQuery)
  const { data: overview } = useQuery(overviewQuery)
  const [params, setParams] = useSearchParams()
  const open = params.get("job") ? Number(params.get("job")) : undefined
  const list = useRef<HTMLDivElement>(null)
  const [showAll, setShowAll] = useState(false)

  const toggle = (id: number) => setParams(open === id ? {} : { job: String(id) }, { replace: true })

  // History by the day each fix finished, newest first.
  const days = useMemo(() => {
    const groups: { title: string; jobs: Job[] }[] = []
    for (const job of history ?? []) {
      const title = day(job.finishedAt ?? job.createdAt)
      const last = groups[groups.length - 1]
      if (last?.title === title) last.jobs.push(job)
      else groups.push({ title, jobs: [job] })
    }
    return groups
  }, [history])

  // Arriving from a toast or the running-fix bar lands on that fix.
  const loaded = !!queue && !!history
  useEffect(() => {
    if (open !== undefined && loaded) list.current?.querySelector(`[data-job="${open}"]`)?.scrollIntoView({ block: "nearest" })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  const recycle = overview?.recycle
  const empty = loaded && !queue.length && !history.length
  // The fix a link points at is shown even when it sits past the cut.
  const allQueued = showAll || (queue?.findIndex((job) => job.id === open) ?? -1) >= queueShown

  return (
    <div ref={list} className="flex flex-col gap-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Activity</h1>
          {empty && <p className="mt-1 text-muted-foreground">No fixes yet. Each one is listed here with its checks and a way to undo it.</p>}
          {recycle && recycle.count > 0 && (
            <p className="mt-1 text-muted-foreground">
              {count(recycle.count, "original")} in the Recycling Bin, {bytes(recycle.bytes)}. Cleared {count(recycle.days, "day")} after each fix.
            </p>
          )}
        </div>
        {empty && (
          <Button variant="outline" className="self-start" nativeButton={false} render={<Link to="/issues" />}>
            See issues
          </Button>
        )}
      </header>

      {!loaded && (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
      )}

      {queue && queue.length > 0 && (
        <div>
          <Group title="Queue">
            {(allQueued ? queue : queue.slice(0, queueShown)).map((job) => (
              <JobRow key={job.id} job={job} open={open === job.id} onToggle={() => toggle(job.id)} />
            ))}
          </Group>
          {!allQueued && queue.length > queueShown && (
            <div className="mt-2 flex items-center gap-3 text-muted-foreground">
              <span>{count(queue.length - queueShown, "more fix", "more fixes")} waiting</span>
              <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                Show all
              </Button>
            </div>
          )}
        </div>
      )}

      {days.map((group) => (
        <Group key={group.title} title={group.title}>
          {group.jobs.map((job) => (
            <JobRow key={job.id} job={job} open={open === job.id} onToggle={() => toggle(job.id)} />
          ))}
        </Group>
      ))}
    </div>
  )
}
