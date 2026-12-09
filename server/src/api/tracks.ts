import type { FixPlan } from "../pipeline/plan.ts"
import type { Probe, Stream } from "../probe/ffprobe.ts"
import { plays, type DeviceProfile } from "../profiles/index.ts"
import { describe } from "../rules/audio.ts"
import type { Track, Tracks } from "./types.ts"

const video: Record<string, string> = { hevc: "HEVC", h264: "H.264", av1: "AV1", vp9: "VP9", mpeg2video: "MPEG-2", mpeg4: "MPEG-4", vc1: "VC-1" }
const subtitles: Record<string, string> = {
  subrip: "SRT",
  ass: "ASS",
  ssa: "SSA",
  hdmv_pgs_subtitle: "PGS",
  dvd_subtitle: "VobSub",
  dvb_subtitle: "DVB",
  mov_text: "Text",
  webvtt: "WebVTT",
}

function resolution(stream: Stream) {
  const width = stream.width ?? 0
  if (width >= 3800) return "4K"
  if (width >= 1900) return "1080p"
  if (width >= 1260) return "720p"
  return stream.height ? `${stream.height}p` : ""
}

function range(stream: Stream) {
  if (JSON.stringify(stream.sideData ?? "").includes("DOVI")) return "Dolby Vision"
  if (stream.color?.includes("smpte2084")) return "HDR10"
  if (stream.color?.includes("arib-std-b67")) return "HLG"
  return ""
}

function label(stream: Stream) {
  if (stream.type === "audio") return describe(stream)
  if (stream.type === "video") {
    return [video[stream.codec] ?? stream.codec.toUpperCase(), resolution(stream), range(stream)].filter(Boolean).join(" ")
  }
  if (stream.type === "subtitle") return subtitles[stream.codec] ?? stream.codec.toUpperCase()
  return stream.title ?? stream.codec
}

function track(stream: Stream, profile: DeviceProfile): Track {
  return {
    type: stream.attachedPic ? "attachment" : stream.type,
    label: label(stream),
    language: stream.language,
    title: stream.title,
    default: stream.default,
    forced: stream.forced,
    playable: stream.type === "audio" ? plays(profile, stream.codec) : undefined,
  }
}

// The file's tracks as they are and as the plan leaves them. With `actual`, the second list is read
// from the finished file rather than predicted.
export function tracks(probe: Probe, profile: DeviceProfile, plan?: FixPlan, actual?: Probe): Tracks {
  const before = probe.streams.map((stream) => track(stream, profile))
  if (!plan) return { before }

  if (plan.kind === "flags") {
    const after = before.map((existing, index) => {
      const edit = plan.tracks.find((t) => t.source === index)
      const result = actual?.streams[index] ? track(actual.streams[index], profile) : { ...existing, ...(edit && { default: edit.default, forced: edit.forced }) }
      const changed = result.default !== existing.default || result.forced !== existing.forced
      return changed ? { ...result, change: "flags" as const } : result
    })
    return { before, after }
  }

  // A track counts as moved when it now comes earlier among the tracks that were already there.
  const rank = (order: number[], source: number, type: Stream["type"]) =>
    order.filter((index) => probe.streams[index]!.type === type).indexOf(source)
  const original = probe.streams.map((s) => s.index)
  const kept = plan.streams.filter((s) => !s.encode).map((s) => s.source)

  const after = plan.streams.map((output, position): Track => {
    const source = probe.streams[output.source]!
    const real = actual?.streams[position]
    if (output.encode) {
      const predicted = { ...source, codec: output.encode.codec, profile: undefined, channels: output.encode.channels ?? source.channels, title: output.encode.title, default: true, forced: false }
      return { ...track(real ?? predicted, profile), change: "added" }
    }
    const predicted = { ...source, default: output.default ?? source.default, forced: output.default === false ? false : source.forced }
    const moved = rank(kept, output.source, source.type) < rank(original, output.source, source.type)
    return { ...track(real ?? predicted, profile), ...(moved && { change: "moved" as const }) }
  })
  return { before, after }
}
