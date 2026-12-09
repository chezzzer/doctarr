import { useQuery } from "@tanstack/react-query"
import type { Job } from "@server/api/types.ts"
import { ClockCounterClockwiseIcon } from "@phosphor-icons/react"
import { format, isToday, isYesterday } from "date-fns"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router"
import { JobCard } from "@/components/job-card"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { bytes, count } from "@/lib/format"
import { historyQuery, overviewQuery, queueQuery } from "@/lib/queries"

// A long queue is cut to its head, since "fix all" on a big library queues hundreds.
const queueShown = 6

const day = (at: number) => (isToday(at) ? "Today" : isYesterday(at) ? "Yesterday" : format(at, "EEEE d MMMM"))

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

  if (!queue || !history) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    )
  }

  // The fix a link points at is shown even when it sits past the cut.
  const allQueued = showAll || queue.findIndex((job) => job.id === open) >= queueShown

  if (!queue.length && !history.length) {
    return (
      <Empty className="mx-auto max-w-3xl border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ClockCounterClockwiseIcon />
          </EmptyMedia>
          <EmptyTitle>No fixes yet</EmptyTitle>
          <EmptyDescription>Every fix shows up here with its checks, its log and a way to undo it.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" nativeButton={false} render={<Link to="/issues" />}>
            See issues
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  const recycle = overview?.recycle

  return (
    <div ref={list} className="mx-auto flex max-w-3xl flex-col gap-6">
      {recycle && recycle.count > 0 && (
        <p className="rounded-lg bg-muted px-3 py-2.5">
          {count(recycle.count, "original")} kept in the Recycling Bin, {bytes(recycle.bytes)}. Each is cleared {recycle.days} days after its fix, or when you confirm
          the fix is good.
        </p>
      )}

      {queue.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-medium">Queue</h2>
          <ol className="flex flex-col gap-2">
            {(allQueued ? queue : queue.slice(0, queueShown)).map((job) => (
              <JobCard key={job.id} job={job} open={open === job.id} onToggle={() => toggle(job.id)} />
            ))}
          </ol>
          {!allQueued && queue.length > queueShown && (
            <div className="mt-2 flex items-center gap-3 px-1 text-muted-foreground">
              <span>{count(queue.length - queueShown, "more fix", "more fixes")} waiting</span>
              <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                Show all
              </Button>
            </div>
          )}
        </section>
      )}

      {days.map((group) => (
        <section key={group.title}>
          <h2 className="mb-2 text-sm font-medium">{group.title}</h2>
          <ol className="flex flex-col gap-2">
            {group.jobs.map((job) => (
              <JobCard key={job.id} job={job} open={open === job.id} onToggle={() => toggle(job.id)} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}
