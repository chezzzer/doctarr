import { run } from "../exec.ts"

export type StreamType = "video" | "audio" | "subtitle" | "attachment" | "data"

export type Stream = {
  index: number
  type: StreamType
  codec: string
  profile?: string
  language?: string
  title?: string
  default: boolean
  forced: boolean
  commentary: boolean
  attachedPic: boolean
  channels?: number
  channelLayout?: string
  bitRate?: number
  width?: number
  height?: number
  pixFmt?: string
  frameRate?: string
  color?: string
  sideData?: unknown[]
}

export type Chapter = { start: number; end: number; title?: string }

export type Probe = {
  format: string
  duration: number
  size: number
  streams: Stream[]
  chapters: Chapter[]
}

type Raw = Record<string, any>

export async function probe(path: string, format?: string): Promise<Probe> {
  const args = ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters"]
  if (format) args.push("-f", format)
  const result = await run(["ffprobe", ...args, path])
  if (result.code !== 0) throw new Error(result.stderr.trim() || `ffprobe exited ${result.code}`)
  const raw: Raw = JSON.parse(result.stdout)
  if (!raw.format || !Array.isArray(raw.streams)) throw new Error("ffprobe returned no streams")
  return {
    format: raw.format.format_name ?? "",
    duration: Number(raw.format.duration) || 0,
    size: Number(raw.format.size) || 0,
    streams: raw.streams.map(stream),
    chapters: (raw.chapters ?? []).map((c: Raw) => ({
      start: Number(c.start_time) || 0,
      end: Number(c.end_time) || 0,
      title: tag(c, "title"),
    })),
  }
}

function tag(raw: Raw, name: string): string | undefined {
  const tags: Record<string, string> = raw.tags ?? {}
  const key = Object.keys(tags).find((k) => k.toLowerCase() === name)
  return key ? tags[key] : undefined
}

function stream(raw: Raw): Stream {
  const disposition = raw.disposition ?? {}
  const title = tag(raw, "title")
  const type = (["video", "audio", "subtitle", "attachment"].includes(raw.codec_type) ? raw.codec_type : "data") as StreamType
  const base: Stream = {
    index: raw.index,
    type,
    codec: raw.codec_name ?? "unknown",
    profile: raw.profile,
    language: tag(raw, "language"),
    title,
    default: disposition.default === 1,
    forced: disposition.forced === 1,
    commentary: disposition.comment === 1 || /commentary/i.test(title ?? ""),
    attachedPic: disposition.attached_pic === 1,
  }
  if (type === "audio") {
    base.channels = raw.channels
    base.channelLayout = raw.channel_layout
    base.bitRate = Number(raw.bit_rate ?? tag(raw, "bps")) || undefined
  }
  if (type === "video") {
    base.width = raw.width
    base.height = raw.height
    base.pixFmt = raw.pix_fmt
    base.frameRate = raw.avg_frame_rate
    base.color = [raw.color_primaries, raw.color_transfer, raw.color_space].map((v) => v ?? "-").join("/")
    base.sideData = raw.side_data_list
  }
  return base
}
