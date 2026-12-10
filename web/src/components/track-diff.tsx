import type { Track, Tracks } from "@server/api/types.ts"
import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react"
import { Pip } from "@/components/meter"
import { count, ordinal } from "@/lib/format"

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

function Row({ track, position, was }: { track: Track; position: number; was?: number }) {
  const flagged = track.change === "flags" && track.default
  const facts = [languageName(track.language), track.default && !flagged && "default"].filter(Boolean).join(", ")
  const Arrow = was && was < position ? ArrowDownIcon : ArrowUpIcon
  return (
    <li className="flex items-center gap-3 py-2">
      <span className="w-3 shrink-0 text-muted-foreground tabular-nums">{position}</span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5">
        <span className="font-medium">{track.label}</span>
        <span className="text-muted-foreground">{facts}</span>
        {track.change === "added" && <span className="font-medium text-success">Added</span>}
        {flagged && <span className="font-medium text-success">Now the default</span>}
        {track.change === "moved" && was && (
          <span className="inline-flex items-center gap-0.5 text-muted-foreground">
            <Arrow className="size-3" />
            was {ordinal(was)}
          </span>
        )}
      </span>
      <span className="flex w-[4.75rem] shrink-0 items-center gap-2">
        <Pip tone={track.playable ? "good" : "bad"} />
        {track.playable ? "Plays" : "Can't play"}
      </span>
    </li>
  )
}

function Table({ title, device, tracks, before, quiet }: { title: string; device?: string; tracks: Track[]; before?: Track[]; quiet?: boolean }) {
  const audio = tracks.filter((track) => track.type === "audio")
  const earlier = before?.filter((track) => track.type === "audio")
  const video = tracks.filter((track) => track.type === "video").length
  const subtitles = tracks.filter((track) => track.type === "subtitle").length
  const rest = [video && count(video, "video track"), subtitles && count(subtitles, "subtitle track")].filter(Boolean).join(" and ")
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 pb-1.5 text-xs text-muted-foreground">
        <h4 className="font-medium text-foreground">{title}</h4>
        {device && <span>On {device}</span>}
      </div>
      <ol className="divide-y border-y">
        {audio.map((track, index) => {
          const was = earlier ? earlier.findIndex((old) => same(old, track)) + 1 : 0
          return <Row key={index} track={track} position={index + 1} was={was || undefined} />
        })}
      </ol>
      {rest && !quiet && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {rest}
          {before && ", unchanged"}
        </p>
      )}
    </div>
  )
}

type Props = { tracks: Tracks; device: string; titles?: [string, string] }

// Audio tracks in file order, as they are and as the fix leaves them. Order is the point: the device only
// plays the file untouched when the first audio track is one it supports.
export function TrackDiff({ tracks, device, titles = ["Now", "After the fix"] }: Props) {
  return (
    <div className="flex flex-col gap-5">
      <Table title={tracks.after ? titles[0] : "Audio tracks"} device={device} tracks={tracks.before} quiet={!!tracks.after} />
      {tracks.after && <Table title={titles[1]} tracks={tracks.after} before={tracks.before} />}
    </div>
  )
}
