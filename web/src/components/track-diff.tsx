import type { Track, Tracks } from "@server/api/types.ts"
import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, CheckIcon, XIcon } from "@phosphor-icons/react"
import { Badge } from "@/components/ui/badge"
import { count, ordinal } from "@/lib/format"
import { cn } from "@/lib/utils"

const languages = new Intl.DisplayNames(["en"], { type: "language" })

function languageName(code?: string) {
  if (!code || code === "und") return
  try {
    return languages.of(code)
  } catch {
    return code
  }
}

const same = (a: Track, b: Track) => a.label === b.label && a.language === b.language && a.title === b.title

function AudioRow({ track, position, was }: { track: Track; position: number; was?: number }) {
  const blocked = position === 1 && track.playable === false
  return (
    <li
      className={cn(
        "flex items-center gap-2.5 rounded-md border px-2.5 py-2",
        track.change === "added" && "border-success/40 bg-success/10",
        blocked && "border-destructive/40 bg-destructive/5",
      )}
    >
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[0.625rem] font-medium tabular-nums">{position}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{track.label}</span>
          <span className="text-muted-foreground">{languageName(track.language)}</span>
          {track.default && <Badge variant="outline">Default</Badge>}
          {track.change === "added" && <Badge className="bg-success text-background">New</Badge>}
          {track.change === "moved" && was && (
            <span className="inline-flex items-center gap-0.5 font-medium text-primary dark:text-sidebar-primary">
              <ArrowUpIcon weight="bold" className="size-3" />
              was {ordinal(was)}
            </span>
          )}
        </div>
        {track.title && <div className="truncate text-muted-foreground">{track.title}</div>}
      </div>
      {track.playable ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-success">
          <CheckIcon weight="bold" className="size-3" />
          Plays
        </span>
      ) : (
        <span className="inline-flex shrink-0 items-center gap-1 text-destructive">
          <XIcon weight="bold" className="size-3" />
          Can't play
        </span>
      )}
    </li>
  )
}

function Column({ title, tracks, before }: { title: string; tracks: Track[]; before?: Track[] }) {
  const audio = tracks.filter((track) => track.type === "audio")
  const earlier = before?.filter((track) => track.type === "audio")
  const video = tracks.filter((track) => track.type === "video").length
  const subtitles = tracks.filter((track) => track.type === "subtitle").length
  const rest = [video && count(video, "video track"), subtitles && count(subtitles, "subtitle track")].filter(Boolean).join(" and ")
  return (
    <div className="min-w-0 flex-1">
      <h4 className="mb-2 font-medium text-muted-foreground">{title}</h4>
      <ol className="flex flex-col gap-1.5">
        {audio.map((track, index) => {
          const was = earlier ? earlier.findIndex((old) => same(old, track)) + 1 : 0
          return <AudioRow key={index} track={track} position={index + 1} was={was || undefined} />
        })}
      </ol>
      {rest && <p className="mt-2 text-muted-foreground">{rest}{before ? ", unchanged" : ""}</p>}
    </div>
  )
}

type Props = { tracks: Tracks; device: string; titles?: [string, string] }

// Audio tracks in file order, as they are and as the fix leaves them. Order is the point: the device only
// plays the file untouched when the first audio track is one it supports.
export function TrackDiff({ tracks, device, titles = ["Now", "After the fix"] }: Props) {
  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <Column title={tracks.after ? titles[0] : "Audio tracks"} tracks={tracks.before} />
        {tracks.after && (
          <>
            <ArrowRightIcon className="mt-9 hidden size-4 shrink-0 text-muted-foreground sm:block" />
            <ArrowDownIcon className="mx-auto size-4 shrink-0 text-muted-foreground sm:hidden" />
            <Column title={titles[1]} tracks={tracks.after} before={tracks.before} />
          </>
        )}
      </div>
      <p className="mt-3 text-muted-foreground">Plays and Can't play are for {device}.</p>
    </div>
  )
}
