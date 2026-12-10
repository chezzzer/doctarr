import { useLayoutEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"

export type Tone = "good" | "warning" | "bad" | "note" | "busy"

const fills: Record<Tone, string> = {
  good: "bg-success",
  warning: "bg-warning",
  bad: "bg-destructive",
  note: "bg-muted-foreground",
  busy: "bg-primary dark:bg-sidebar-primary",
}

// Shares out a fixed number of ticks by size. Anything that exists gets at least one, so one bad file in a
// thousand still shows, and the ticks always add up to the whole scale.
export function allot(counts: number[], slots: number) {
  const total = counts.reduce((sum, count) => sum + count, 0)
  if (!total) return counts.map(() => 0)
  const exact = counts.map((count) => (count / total) * slots)
  const given = exact.map((value, index) => (counts[index]! > 0 ? Math.max(1, Math.floor(value)) : 0))
  let spare = slots - given.reduce((sum, count) => sum + count, 0)
  while (spare !== 0) {
    const step = spare > 0 ? 1 : -1
    const owed = (index: number) => (exact[index]! - given[index]!) * step
    let pick = -1
    for (let index = 0; index < counts.length; index++) {
      if (!counts[index] || (step < 0 && given[index]! <= 1)) continue
      if (pick < 0 || owed(index) > owed(pick)) pick = index
    }
    if (pick < 0) break
    given[pick]! += step
    spare -= step
  }
  return given
}

// Tick and gap in pixels. Whole pixels keep every tick the same width at any size.
const tick = 2
const gap = 3

type Props = { parts: { tone: Tone; count: number }[]; total: number; label: string; className?: string }

// A scale of fine ticks, like the one on a syringe or a thermometer, marked by what each share of `total` is.
// What is left over stays unmarked. It draws as many ticks as fit its width.
export function Meter({ parts, total, label, className }: Props) {
  const scale = useRef<HTMLDivElement>(null)
  const [slots, setSlots] = useState(0)

  useLayoutEffect(() => {
    const element = scale.current
    if (!element) return
    const fit = () => setSlots(Math.max(1, Math.floor((element.clientWidth + gap) / (tick + gap))))
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const rest = Math.max(0, total - parts.reduce((sum, part) => sum + part.count, 0))
  const given = allot([...parts.map((part) => part.count), rest], slots)
  const tones = parts.flatMap((part, index) => Array.from({ length: given[index]! }, () => part.tone))

  return (
    <div ref={scale} role="img" aria-label={label} className={cn("flex h-5 justify-between", className)}>
      {Array.from({ length: slots }, (_, index) => (
        <span key={index} style={{ width: tick }} className={cn("h-full shrink-0 rounded-[1px]", tones[index] ? fills[tones[index]] : "bg-foreground/15")} />
      ))}
    </div>
  )
}

// One tick by itself: the mark for a single file, track or finding.
export function Pip({ tone, label, className }: { tone?: Tone; label?: string; className?: string }) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-block h-3 w-[3px] shrink-0 rounded-[1px]", tone ? fills[tone] : "bg-foreground/20", className)}
    />
  )
}
