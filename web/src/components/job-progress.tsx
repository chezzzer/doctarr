import type { Job } from "@server/api/types.ts"
import { Progress } from "@/components/ui/progress"
import { speed, wait } from "@/lib/format"

export const phases = { building: "Building the new file", verifying: "Checking it against the original", swapping: "Swapping it in" }

export const phaseOf = (job: Job) => (job.phase ? phases[job.phase] : job.kind === "flags" ? "Editing the flags" : "Starting")

// What a running fix has left: speed while it writes, time once there is enough to judge by.
export function remaining(job: Job) {
  const parts = [
    job.phase === "building" && job.bytesPerSecond ? speed(job.bytesPerSecond) : undefined,
    job.eta !== undefined ? `${wait(job.eta)} left` : undefined,
  ].filter(Boolean)
  return parts.join(", ")
}

export function JobProgress({ job }: { job: Job }) {
  const percent = Math.round(job.progress * 100)
  return (
    <div className="flex flex-col gap-1.5">
      <Progress value={percent} aria-label={`${phaseOf(job)}, ${percent}%`} />
      <div className="flex justify-between gap-3 text-muted-foreground tabular-nums">
        <span>{phaseOf(job)}</span>
        <span>
          {percent}%{remaining(job) && `, ${remaining(job)}`}
        </span>
      </div>
    </div>
  )
}
