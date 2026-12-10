import type { IssueDetail, Overview } from "@server/api/types.ts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { about, bytes, count } from "@/lib/format"
import { useFix } from "@/lib/queries"

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2.5 sm:grid-cols-[6.5rem_1fr] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const guess = (measured: boolean) => (measured ? "" : ", a rough guess")

type FixProps = { issue: IssueDetail; open: boolean; onOpenChange: (open: boolean) => void; onQueued?: (job: number) => void }

// Says exactly what will change before anything does.
export function FixDialog({ issue, open, onOpenChange, onQueued }: FixProps) {
  const fix = useFix()
  const rewrite = issue.kind === "rewrite"
  const start = () =>
    fix.mutate(
      { ids: [issue.id] },
      {
        onSuccess({ queued }) {
          if (queued[0]) onQueued?.(queued[0])
          onOpenChange(false)
        },
      },
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Fix this file?</DialogTitle>
          <DialogDescription className="break-all">{issue.name}</DialogDescription>
        </DialogHeader>
        <dl className="divide-y border-y">
          <Row label="Changes">{issue.summary}</Row>
          <Row label="Unchanged">
            {rewrite ? "Video, subtitles, chapters and existing audio, checked against the original before the swap" : "Everything else, the file is edited in place"}
          </Row>
          <Row label="Original">{rewrite ? "Goes to this root folder's Recycling Bin" : "No copy is made, the old flags are remembered"}</Row>
          <Row label={rewrite ? "Kept for" : "Undo"}>
            {rewrite ? "" : "For "}
            {count(issue.recycleDays, "day")}, or until you confirm the fix
          </Row>
          {issue.estimate && (
            <Row label="Takes">
              {sentence(about(issue.estimate.seconds))}
              {guess(issue.estimate.measured)}
              {rewrite && `. Needs ${bytes(issue.estimate.bytes * 1.1)} free`}
            </Row>
          )}
        </dl>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={start} disabled={fix.isPending}>
            Fix this file
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type FixAllProps = { overview: Overview; open: boolean; onOpenChange: (open: boolean) => void }

export function FixAllDialog({ overview, open, onOpenChange }: FixAllProps) {
  const fix = useFix()
  const { count: files, bytes: size, seconds, measured } = overview.fixable
  const free = Math.min(...overview.rootFolders.filter((folder) => folder.mode !== "report" && folder.freeSpace).map((folder) => folder.freeSpace!))
  const tight = Number.isFinite(free) && size > free
  const start = () => fix.mutate({ all: true }, { onSuccess: () => onOpenChange(false) })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Fix {count(files, "file")}?</DialogTitle>
          <DialogDescription>One at a time, smallest first.</DialogDescription>
        </DialogHeader>
        <dl className="divide-y border-y">
          <Row label="Checks">Each new file is checked against its original before the swap</Row>
          <Row label="Takes">
            {sentence(about(seconds))} in total{guess(measured)}
          </Row>
          <Row label="Space">
            Up to {bytes(size)} until the originals clear in {count(overview.recycle.days, "day")}
            {Number.isFinite(free) && `. ${bytes(free)} is free`}
            {tight && <span className="mt-1 block text-warning">More than is free. A fix that doesn't fit is skipped. Confirm finished fixes to make room.</span>}
          </Row>
          <Row label="Undo">From Activity, until each original clears</Row>
        </dl>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={start} disabled={fix.isPending}>
            Fix {count(files, "file")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
