import { createHash } from "node:crypto"
import { copyFile, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

export const scratch = process.env.DOCTARR_SCRATCH ?? "/tmp/doctarr-test"
export const tinyfs = process.env.DOCTARR_TINYFS ?? "/tinyfs"

const cache = join(scratch, "fixtures")
const encoders = { truehd: "truehd", dts: "dca", ac3: "ac3", eac3: "eac3", aac: "aac" }

export type Audio = {
  codec: keyof typeof encoders
  channels?: 2 | 6
  language?: string
  title?: string
  default?: boolean
  forced?: boolean
}

type Extras = { subtitles?: boolean; chapters?: boolean; attachment?: boolean; seconds?: number; container?: "mkv" | "mp4" }

async function sh(cmd: string[]) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) throw new Error(`${cmd[0]} exited ${code}: ${err}`)
  return out
}

// A small MKV with a test-pattern video and the given audio tracks, built once and cached.
export async function fixture(name: string, audio: Audio[], extras: Extras = {}) {
  const out = join(cache, `${name}.${extras.container ?? "mkv"}`)
  if (await Bun.file(out).exists()) return out
  await mkdir(cache, { recursive: true })
  const seconds = extras.seconds ?? 6

  const args = [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", `testsrc=size=320x180:rate=24:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
  ]
  let inputs = 2
  const maps = ["-map", "0:v"]

  const split = audio.map((_, i) => `[s${i}]`).join("")
  const pans = audio.map((a, i) => {
    const layout = (a.channels ?? 6) === 6 ? "5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0" : "stereo|c0=c0|c1=c0"
    return `[s${i}]pan=${layout}[a${i}]`
  })
  args.push("-filter_complex", `[1:a]asplit=${audio.length}${split};${pans.join(";")}`)
  audio.forEach((_, i) => maps.push("-map", `[a${i}]`))

  if (extras.subtitles) {
    const srt = join(cache, "subs.srt")
    await writeFile(srt, "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n")
    args.push("-i", srt)
    maps.push("-map", `${inputs++}:s`)
  }
  if (extras.chapters) {
    const meta = join(cache, "chapters.txt")
    const half = (seconds * 1000) / 2
    await writeFile(
      meta,
      `;FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=${half}\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=${half}\nEND=${seconds * 1000}\ntitle=Two\n`,
    )
    args.push("-i", meta)
    maps.push("-map_chapters", String(inputs++))
  }
  if (extras.attachment) {
    const font = join(cache, "font.ttf")
    await writeFile(font, "not really a font")
    maps.push("-attach", font, "-metadata:s:t", "mimetype=application/x-truetype-font")
  }

  args.push(...maps, "-c:v", "mpeg4", "-q:v", "5", "-c:s", "srt", "-strict", "-2")
  audio.forEach((a, i) => {
    args.push(`-c:a:${i}`, encoders[a.codec], `-metadata:s:a:${i}`, `language=${a.language ?? "eng"}`)
    if (a.title) args.push(`-metadata:s:a:${i}`, `title=${a.title}`)
    const flags = [a.default && "default", a.forced && "forced"].filter(Boolean).join("+")
    args.push(`-disposition:a:${i}`, flags || "0")
  })
  await sh(["ffmpeg", ...args, out])
  return out
}

// A fresh library folder holding a copy of the fixture, old enough to count as settled.
export async function library(source: string, relative = "Movie (2020)/Movie (2020).mkv", base = scratch) {
  const root = join(base, `lib-${crypto.randomUUID().slice(0, 8)}`)
  const path = join(root, relative)
  await mkdir(dirname(path), { recursive: true })
  await copyFile(source, path)
  await age(path)
  return { root, path }
}

export async function age(path: string, seconds = 3600) {
  const then = new Date(Date.now() - seconds * 1000)
  await utimes(path, then, then)
}

export async function sha256(path: string) {
  return createHash("sha256").update(await readFile(path)).digest("hex")
}

export async function exists(path: string) {
  return stat(path).then(() => true, () => false)
}

export async function videoHash(path: string) {
  return sh(["ffmpeg", "-v", "error", "-i", path, "-map", "0:v", "-c", "copy", "-f", "streamhash", "-hash", "sha256", "-"])
}

export async function truncate(path: string, keep = 0.5) {
  const bytes = await readFile(path)
  await writeFile(path, bytes.subarray(0, Math.floor(bytes.length * keep)))
}

export const ffmpeg = (...args: string[]) => sh(["ffmpeg", "-v", "error", "-y", ...args])

export async function cleanup(...roots: string[]) {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
}
