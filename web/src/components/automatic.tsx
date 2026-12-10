import { useQuery } from "@tanstack/react-query"
import type { Automatic, AutomaticRule, Hours } from "@server/api/types.ts"
import { useState } from "react"
import { toast } from "sonner"
import { Section } from "@/components/section"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { bytes, count } from "@/lib/format"
import { automaticQuery, overviewQuery, useApproveTrial, useAutomaticAction, useSaveSettings } from "@/lib/queries"

// The fixes of a rule that go first, shown before any of them starts.
export function TrialDialog({ rule, needed, onClose }: { rule: AutomaticRule; needed: number; onClose: () => void }) {
  const approve = useApproveTrial()
  const { data: overview } = useQuery(overviewQuery)
  const fixes = rule.waiting
  const left = rule.remaining - fixes.length
  const after = rule.passed + rule.running + fixes.length >= needed

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Start {fixes.length === 1 ? "this fix" : `these ${fixes.length} fixes`}?</DialogTitle>
          <DialogDescription>{rule.name}</DialogDescription>
        </DialogHeader>
        <ul className="divide-y border-y">
          {fixes.map((fix) => (
            <li key={fix.issueId} className="py-2.5">
              <div className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 truncate font-medium">{fix.name}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{bytes(fix.size)}</span>
              </div>
              <p className="text-muted-foreground">{fix.summary}</p>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">
          {after
            ? left > 0
              ? `Once ${fixes.length === 1 ? "it has" : "they have"} finished, the other ${count(left, "file")} and any new ones are fixed without asking.`
              : `Once ${fixes.length === 1 ? "it has" : "they have"} finished, new files with this problem are fixed without asking.`
            : `${needed} fixes have to finish before this is fixed without asking.`}
          {overview && ` Each original is kept ${count(overview.recycle.days, "day")}.`}
        </p>
        {approve.error && (
          <p role="alert" className="text-destructive">
            {approve.error.message}
          </p>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Not yet</DialogClose>
          <Button disabled={approve.isPending} onClick={() => approve.mutate({ rule: rule.rule, ids: fixes.map((fix) => fix.issueId) }, { onSuccess: onClose })}>
            Start {count(fixes.length, "fix", "fixes")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function standing(rule: AutomaticRule, needed: number, hours: Automatic["hours"]) {
  if (rule.state === "paused") return `Paused. ${rule.reason}`
  if (rule.state === "trusted" && rule.remaining && hours && !hours.open) return `${count(rule.remaining, "file")} waiting for ${hours.from}`
  if (rule.state === "trusted") return rule.remaining ? `Fixing by itself, ${count(rule.remaining, "file")} to go` : "Fixes by itself"
  if (rule.waiting.length) return `${count(rule.waiting.length, "fix", "fixes")} waiting for your OK`
  if (rule.running) return `${count(rule.running, "trial fix", "trial fixes")} running`
  return `On trial, ${rule.passed} of ${needed} done`
}

// Reads a time the way people type it: 1, 1:00, 01:00 or 0100. The server keeps 24-hour times.
function clockTime(typed: string) {
  const found = /^(\d{1,2})(?::?(\d{2}))?$/.exec(typed.trim())
  if (!found || Number(found[1]) > 23 || Number(found[2] ?? 0) > 59) return undefined
  return `${found[1]!.padStart(2, "0")}:${found[2] ?? "00"}`
}

// The part of the day automatic fixes may start in. Both times empty means any time.
function HoursField({ data }: { data: Automatic }) {
  const save = useSaveSettings()
  const [typed, setTyped] = useState<Partial<Hours>>()
  const shown = { from: typed?.from ?? data.hours?.from ?? "", to: typed?.to ?? data.hours?.to ?? "" }
  const read = { from: clockTime(shown.from), to: clockTime(shown.to) }
  const wrong = (side: keyof Hours) => (shown[side].trim() !== "" && !read[side]) || (!!read.from && read.from === read.to)

  function commit() {
    const done = () => setTyped(undefined)
    if (!shown.from.trim() && !shown.to.trim()) return data.hours ? save.mutate({ automaticHours: null }, { onSettled: done }) : done()
    if (!read.from || !read.to || read.from === read.to) return
    if (read.from === data.hours?.from && read.to === data.hours?.to) return done()
    save.mutate({ automaticHours: { from: read.from, to: read.to } }, { onSettled: done })
  }

  const time = (side: keyof Hours, label: string, placeholder: string) => (
    <Input
      id={`automatic-${side}`}
      inputMode="numeric"
      autoComplete="off"
      aria-label={label}
      aria-invalid={wrong(side) || undefined}
      placeholder={placeholder}
      value={shown[side]}
      onChange={(event) => setTyped({ ...shown, [side]: event.target.value })}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
      className="w-16 text-center"
    />
  )

  return (
    <Field orientation="horizontal" className="border-b py-3">
      <FieldContent>
        <FieldLabel htmlFor="automatic-from">Hours</FieldLabel>
        <FieldDescription>
          Fixes that weren't asked for start only between these times. Leave both empty for any time. The server's clock says {data.clock}, {data.timeZone}.
        </FieldDescription>
      </FieldContent>
      <div className="flex shrink-0 items-center gap-2">
        {time("from", "Start fixing at", "01:00")}
        <span className="text-muted-foreground">to</span>
        {time("to", "Stop starting fixes at", "07:00")}
      </div>
    </Field>
  )
}

// How each rule stands in the folders that fix automatically. Shown only when there is such a folder.
export function AutomaticSection() {
  const { data } = useQuery(automaticQuery)
  const act = useAutomaticAction()
  const [reviewing, setReviewing] = useState<string>()
  if (!data?.on) return null
  const open = data.rules.find((rule) => rule.rule === reviewing && rule.waiting.length)
  const run = (action: "resume" | "reset", rule: AutomaticRule) => act.mutate({ rule: rule.rule, action }, { onError: (error) => toast.error(error.message) })

  return (
    <Section title="Automatic fixing">
      <HoursField data={data} />
      <ul className="divide-y border-b">
        {data.rules.map((rule) => (
          <li key={rule.rule} className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2 py-3">
            <div className="min-w-0">
              <p className="font-medium">{rule.name}</p>
              <p className={rule.state === "paused" ? "text-destructive" : "text-muted-foreground"}>{standing(rule, data.needed, data.hours)}</p>
            </div>
            {rule.state === "paused" ? (
              <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run("resume", rule)}>
                Resume
              </Button>
            ) : rule.state === "trusted" ? (
              <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run("reset", rule)}>
                Ask before the next {data.needed}
              </Button>
            ) : (
              rule.waiting.length > 0 && (
                <Button size="sm" onClick={() => setReviewing(rule.rule)}>
                  Review
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
      {data.shortOfSpace.length > 0 && <p className="pt-3 text-muted-foreground">Waiting for free space in {data.shortOfSpace.join(", ")}.</p>}
      {open && <TrialDialog rule={open} needed={data.needed} onClose={() => setReviewing(undefined)} />}
    </Section>
  )
}
