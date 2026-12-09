import { cn } from "@/lib/utils"

type Props = { value: number; scanning?: boolean; className?: string; children?: React.ReactNode }

const radius = 42
const length = 2 * Math.PI * radius

// Share of a root folder's files with nothing wrong. While a scan runs it shows the scan's progress instead.
export function HealthRing({ value, scanning, className, children }: Props) {
  const share = Math.max(0, Math.min(1, value))
  return (
    <div className={cn("relative size-24 shrink-0", className)}>
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden>
        <circle cx="50" cy="50" r={radius} fill="none" strokeWidth="8" className="stroke-muted" />
        {/* A round cap draws a dot even at zero length, so nothing is drawn until there is something to show. */}
        {share > 0 && (
          <circle
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${share * length} ${length}`}
            className={cn("transition-[stroke-dasharray] duration-500", scanning ? "stroke-primary dark:stroke-sidebar-primary" : "stroke-success")}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  )
}
