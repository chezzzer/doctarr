import type { IssueDetail, Overview } from "@server/api/types.ts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { about, bytes, count } from "@/lib/format"
import { useFix } from "@/lib/queries"

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[9.5rem_1fr] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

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
        <dl className="divide-y">
          <Row label="What changes">{issue.summary}</Row>
          <Row label="What stays identical">
            {rewrite
              ? "Video, subtitles, chapters and the existing audio. They are copied, not re-encoded, and checked against the original before the swap."
              : "Everything else. The file is edited in place and not rewritten."}
          </Row>
          <Row label="Where the original goes">
            {rewrite
              ? "Into the Recycling Bin inside this root folder, the moment the new file has passed every check."
              : "Nowhere. The old flags are remembered so the change can be undone."}
          </Row>
          <Row label="How long it's kept">
            {issue.recycleDays} days, or until you confirm the fix is good. Until then one click puts it back.
          </Row>
          {issue.estimate && (
            <Row label="Time and space">
              Takes {about(issue.estimate.seconds)}
              {!issue.estimate.measured && ", a rough guess until the first fix has run"}.
              {rewrite && ` Needs ${bytes(issue.estimate.bytes * 1.1)} free while it runs.`}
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
  const free = Math.min(...overview.rootFolders.filter((folder) => folder.mode === "ask" && folder.freeSpace).map((folder) => folder.freeSpace!))
  const tight = Number.isFinite(free) && size > free
  const start = () => fix.mutate({ all: true }, { onSuccess: () => onOpenChange(false) })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Fix {count(files, "file")}?</DialogTitle>
          <DialogDescription>They run one at a time, smallest first. Each is checked against its original before it is swapped in.</DialogDescription>
        </DialogHeader>
        <dl className="divide-y">
          <Row label="Time">
            Takes {about(seconds)} in total{!measured && ", a rough guess until the first fix has run"}.
          </Row>
          <Row label="Disk space">
            Originals stay in the Recycling Bin for {overview.recycle.days} days, so this can use up to {bytes(size)} until then.
            {Number.isFinite(free) && ` ${bytes(free)} is free.`}
            {tight && (
              <span className="mt-1 block text-warning">
                That is more than is free. A fix that doesn't fit is skipped, never forced. Confirm finished fixes as good to make room.
              </span>
            )}
          </Row>
          <Row label="Undo">Every fix can be put back from Activity until its original is cleared.</Row>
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
