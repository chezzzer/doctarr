import type { Probe } from "../probe/ffprobe.ts"

export type Encode = { codec: string; bitrate: string; channels?: number; title: string }

// One stream of the rewritten file, in output order. `source` is the stream's index in the original.
export type OutputStream = { source: number; default?: boolean; encode?: Encode }

export type RewritePlan = { kind: "rewrite"; streams: OutputStream[] }
export type FlagsPlan = { kind: "flags"; tracks: { source: number; default: boolean; forced: boolean }[] }
export type FixPlan = RewritePlan | FlagsPlan

export const isMatroska = (probe: Probe) => probe.format.split(",").includes("matroska")

// Returns why the plan cannot be applied to this file, or nothing when it can.
export function mismatch(plan: FixPlan, probe: Probe): string | undefined {
  if (!isMatroska(probe)) return "Only MKV files can be fixed"
  const sources = plan.kind === "rewrite" ? plan.streams : plan.tracks
  if (sources.some((s) => !probe.streams[s.source])) return "The file no longer matches the plan"
  if (plan.kind === "flags") {
    return plan.tracks.some((t) => probe.streams[t.source]!.type !== "audio") ? "The file no longer matches the plan" : undefined
  }
  if (plan.streams.some((s) => s.encode && probe.streams[s.source]!.type !== "audio")) return "The file no longer matches the plan"
  const kept = new Set(plan.streams.map((s) => s.source))
  return probe.streams.every((s) => kept.has(s.index)) ? undefined : "The plan would drop a stream"
}

export function rewriteArgs(plan: RewritePlan, input: string, output: string, threads: number) {
  const args = ["-i", input]
  for (const stream of plan.streams) args.push("-map", `0:${stream.source}`)
  args.push("-map_chapters", "0", "-map_metadata", "0", "-c", "copy")
  plan.streams.forEach((stream, i) => {
    if (stream.encode) {
      args.push(`-c:${i}`, stream.encode.codec, `-b:${i}`, stream.encode.bitrate)
      if (stream.encode.channels) args.push(`-ac:${i}`, String(stream.encode.channels))
      args.push(`-metadata:s:${i}`, `title=${stream.encode.title}`)
    }
    if (stream.default !== undefined) args.push(`-disposition:${i}`, stream.default ? "default" : "-default-forced")
  })
  // -f matroska because the temp file does not end in .mkv
  args.push("-threads", String(threads), "-f", "matroska", "-y", output)
  return args
}

export function flagArgs(tracks: FlagsPlan["tracks"], probe: Probe, path: string) {
  const audio = probe.streams.filter((s) => s.type === "audio").map((s) => s.index)
  const args = [path]
  for (const track of tracks) {
    args.push("--edit", `track:a${audio.indexOf(track.source) + 1}`)
    args.push("--set", `flag-default=${Number(track.default)}`, "--set", `flag-forced=${Number(track.forced)}`)
  }
  return args
}
