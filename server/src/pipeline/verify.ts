import { ffmpeg, type Progress } from "../exec.ts"
import { probe, type Probe, type Stream } from "../probe/ffprobe.ts"
import type { RewritePlan } from "./plan.ts"

export type Check = { id: string; label: string; ok: boolean; detail?: string }

type Options = { signal?: AbortSignal; onProgress?: (fraction: number) => void }

const labels = {
  parse: "The new file opens and reads cleanly",
  duration: "Same running time, within half a second",
  streams: "Every original track, chapter and attachment is still there",
  hdr: "HDR and Dolby Vision data are unchanged",
  video: "Video is identical, bit for bit",
  audio: "The new audio track plays from start to end",
  spot: "Plays at the start, middle and end",
}

const check = (id: keyof typeof labels, problem?: string): Check => ({ id, label: labels[id], ok: !problem, detail: problem })

// One read of the file: hashes every video stream and, if asked, decodes one audio stream.
async function pass(path: string, format: string | undefined, source: Probe, audio: number | undefined, options: Options) {
  const args = [...(format ? ["-f", format] : []), "-i", path]
  const hasVideo = source.streams.some((s) => s.type === "video")
  if (hasVideo) args.push("-map", "0:v", "-c", "copy", "-f", "streamhash", "-hash", "sha256", "pipe:1")
  if (audio !== undefined) args.push("-map", `0:${audio}`, "-f", "null", "-")
  if (!hasVideo && audio === undefined) return { hashes: "", errorCount: 0, failed: undefined }
  const result = await ffmpeg(args, {
    background: true,
    signal: options.signal,
    onProgress: (p: Progress) => options.onProgress?.(source.duration ? Math.min(1, p.seconds / source.duration) : 0),
  })
  if (result.stopped === "cancelled") throw new Error("Cancelled")
  const failed = result.code === 0 ? undefined : result.errors.slice(0, 3).join("; ") || `ffmpeg exited ${result.code}`
  return { hashes: result.stdout.trim(), errorCount: result.errorCount, failed }
}

async function plays(path: string, format: string | undefined, at: number, signal?: AbortSignal) {
  let seconds = 0
  const result = await ffmpeg(
    ["-ss", String(at), "-t", "2", ...(format ? ["-f", format] : []), "-i", path, "-map", "0:v:0?", "-map", "0:a:0?", "-f", "null", "-"],
    { background: true, signal, onProgress: (p) => (seconds = Math.max(seconds, p.seconds)) },
  )
  if (result.stopped === "cancelled") throw new Error("Cancelled")
  return result.code === 0 && seconds > 0
}

function streamProblem(expected: Stream, actual: Stream | undefined, planned: RewritePlan["streams"][number]) {
  if (!actual) return `track ${expected.index} is missing`
  if (actual.type !== expected.type) return `track ${actual.index} is ${actual.type}, expected ${expected.type}`
  if ((actual.language ?? "") !== (expected.language ?? "")) return `track ${actual.index} lost its language tag`
  if (planned.default !== undefined && actual.default !== planned.default) return `track ${actual.index} has the wrong default flag`
  if (planned.encode) {
    if (actual.codec !== planned.encode.codec) return `new track is ${actual.codec}, expected ${planned.encode.codec}`
    const channels = planned.encode.channels ?? expected.channels
    return actual.channels === channels ? undefined : `new track has ${actual.channels} channels, expected ${channels}`
  }
  const same = (["codec", "profile", "channels", "title", "width", "height", "pixFmt", "frameRate"] as const).find(
    (key) => actual[key] !== expected[key],
  )
  return same ? `track ${actual.index} changed its ${same}` : undefined
}

function compareStreams(original: Probe, output: Probe, plan: RewritePlan) {
  if (output.streams.length !== plan.streams.length) {
    return `expected ${plan.streams.length} tracks, the new file has ${output.streams.length}`
  }
  for (const [i, planned] of plan.streams.entries()) {
    const problem = streamProblem(original.streams[planned.source]!, output.streams[i], planned)
    if (problem) return problem
  }
  if (output.chapters.length !== original.chapters.length) return "chapters are missing"
  const moved = original.chapters.find((chapter, i) => {
    const copy = output.chapters[i]!
    return copy.title !== chapter.title || Math.abs(copy.start - chapter.start) > 0.5
  })
  return moved ? "chapters changed" : undefined
}

function compareHdr(original: Probe, output: Probe) {
  const video = (p: Probe) => p.streams.filter((s) => s.type === "video").map((s) => [s.color, s.sideData ?? []])
  return JSON.stringify(video(original)) === JSON.stringify(video(output)) ? undefined : "colour or HDR metadata differs"
}

// Compares a rewritten file against its original. Stops at the first failed check, since the later ones read the whole file.
export async function verifyRewrite(original: Probe, path: string, tmp: string, plan: RewritePlan, options: Options = {}) {
  const checks: Check[] = []
  const add = (id: keyof typeof labels, problem?: string) => {
    checks.push(check(id, problem))
    return !problem
  }

  const output = await probe(tmp, "matroska").catch((error: Error) => error)
  if (output instanceof Error) {
    add("parse", output.message)
    return { checks }
  }
  add("parse")

  const drift = Math.abs(output.duration - original.duration)
  if (!add("duration", drift > 0.5 ? `differs by ${drift.toFixed(2)} s` : undefined)) return { checks, output }
  if (!add("streams", compareStreams(original, output, plan))) return { checks, output }
  if (!add("hdr", compareHdr(original, output))) return { checks, output }

  const encoded = plan.streams.findIndex((s) => s.encode)
  const source = encoded < 0 ? undefined : plan.streams[encoded]!.source
  const before = await pass(path, undefined, original, source, { ...options, onProgress: (f) => options.onProgress?.(f / 2) })
  const after = await pass(tmp, "matroska", output, encoded < 0 ? undefined : encoded, {
    ...options,
    onProgress: (f) => options.onProgress?.(0.5 + f / 2),
  })

  const videoProblem = after.failed ?? (before.hashes === after.hashes ? undefined : "video data differs from the original")
  if (!add("video", before.failed ? `could not read the original: ${before.failed}` : videoProblem)) return { checks, output }
  if (encoded >= 0) {
    const worse = after.errorCount > before.errorCount
    const detail = `${after.errorCount} decode errors, the source track has ${before.errorCount}`
    if (!add("audio", worse ? detail : undefined)) return { checks, output }
  }

  const points = [0, output.duration / 2, Math.max(0, output.duration - 3)]
  for (const at of points) {
    if (await plays(tmp, "matroska", at, options.signal)) continue
    add("spot", `could not decode at ${Math.round(at)} s`)
    return { checks, output }
  }
  add("spot")
  return { checks, output }
}
