import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { appendFile, chmod, chown, link, readdir, stat, statfs, utimes, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { openDb } from "../server/src/db/index.ts"
import { discardOriginal, repair, restore, runFix, type FixOptions } from "../server/src/pipeline/index.ts"
import type { FixPlan } from "../server/src/pipeline/plan.ts"
import { probe } from "../server/src/probe/ffprobe.ts"
import { age, cleanup, exists, ffmpeg, fixture, library, scratch, sha256, tinyfs, truncate, videoHash } from "./fixtures.ts"

const db = openDb(join(scratch, `pipeline-${crypto.randomUUID().slice(0, 8)}.sqlite`))
const options: FixOptions = { settleMs: 60_000, allowHardlinks: false, threads: 2 }
const roots: string[] = []
let nextJob = 1

// video, TrueHD (default, forced), E-AC3 (default), subtitles, attachment
const reorder: FixPlan = {
  kind: "rewrite",
  streams: [{ source: 0 }, { source: 2, default: true }, { source: 1, default: false }, { source: 3 }, { source: 4 }],
}
// video, TrueHD, subtitles
const add: FixPlan = {
  kind: "rewrite",
  streams: [
    { source: 0 },
    { source: 1, default: true, encode: { codec: "eac3", bitrate: "640k", title: "Dolby Digital Plus 5.1 (compatibility)" } },
    { source: 1, default: false },
    { source: 2 },
  ],
}

let both: string
let lossless: string
let flagged: string

beforeAll(async () => {
  both = await fixture(
    "truehd-eac3",
    [
      { codec: "truehd", title: "TrueHD 5.1", default: true, forced: true },
      { codec: "eac3", title: "DD+ 5.1", default: true },
    ],
    { subtitles: true, chapters: true, attachment: true },
  )
  lossless = await fixture("truehd-only", [{ codec: "truehd", default: true }], { subtitles: true })
  flagged = await fixture("ac3-truehd-default", [
    { codec: "ac3", title: "DD 5.1" },
    { codec: "truehd", title: "TrueHD 5.1", default: true, forced: true },
  ])
})

afterAll(() => cleanup(...roots))

async function lib(source: string, base?: string) {
  const made = await library(source, undefined, base)
  roots.push(made.root)
  return made
}

const job = (made: { root: string; path: string }, plan: FixPlan) => ({ id: nextJob++, ...made, plan })

async function leftovers(path: string) {
  return exists(join(dirname(path), ".doctarr-tmp"))
}

async function recycled(root: string) {
  const bin = join(root, ".doctarr-recycle")
  if (!(await exists(bin))) return []
  return (await readdir(bin, { recursive: true })).filter((name) => name.endsWith(".mkv"))
}

describe("a fix that works", () => {
  test("moves a playable track to the front without touching the video", async () => {
    const made = await lib(both)
    await chown(made.path, 1234, 2345)
    await chmod(made.path, 0o640)
    await age(made.path)
    const original = await sha256(made.path)
    const video = await videoHash(made.path)

    const result = await runFix(db, job(made, reorder), options)

    expect(result.error).toBeUndefined()
    expect(result.ok).toBe(true)
    expect(result.checks.every((check) => check.ok)).toBe(true)

    const after = await probe(made.path)
    expect(after.streams.map((s) => s.codec)).toEqual(["mpeg4", "eac3", "truehd", "subrip", "ttf"])
    expect(after.streams[1]).toMatchObject({ default: true, title: "DD+ 5.1", language: "eng" })
    expect(after.streams[2]).toMatchObject({ default: false, title: "TrueHD 5.1" })
    expect(after.chapters.map((c) => c.title)).toEqual(["One", "Two"])
    expect(await videoHash(made.path)).toBe(video)

    const owner = await stat(made.path)
    expect([owner.uid, owner.gid, owner.mode & 0o777]).toEqual([1234, 2345, 0o640])

    const today = new Date().toISOString().slice(0, 10)
    expect(result.recyclePath).toBe(join(made.root, ".doctarr-recycle", today, "Movie (2020)/Movie (2020).mkv"))
    expect(await sha256(result.recyclePath!)).toBe(original)
    expect(await leftovers(made.path)).toBe(false)
  })

  test("adds a Dolby Digital Plus track first and keeps the lossless one second", async () => {
    const made = await lib(lossless)
    const before = await probe(made.path)
    const video = await videoHash(made.path)

    const result = await runFix(db, job(made, add), options)

    expect(result.error).toBeUndefined()
    const after = await probe(made.path)
    expect(after.streams.map((s) => s.codec)).toEqual(["mpeg4", "eac3", "truehd", "subrip"])
    expect(after.streams[1]).toMatchObject({
      default: true,
      channels: 6,
      language: "eng",
      title: "Dolby Digital Plus 5.1 (compatibility)",
    })
    expect(after.streams[2]!.default).toBe(false)
    expect(Math.abs(after.duration - before.duration)).toBeLessThan(0.5)
    expect(await videoHash(made.path)).toBe(video)
    expect(result.command).toContain("-c:1 eac3")
    expect(result.command).not.toContain("max_interleave_delta")
  })

  test("restore puts the original back byte for byte", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)
    const fix = job(made, reorder)
    await runFix(db, fix, options)
    expect(await sha256(made.path)).not.toBe(original)

    await restore(db, fix.id)

    expect(await sha256(made.path)).toBe(original)
    expect(await recycled(made.root)).toEqual([])
    expect(await leftovers(made.path)).toBe(false)
    await expect(restore(db, fix.id)).rejects.toThrow()
  })

  test("restore refuses when the fixed file has been replaced since", async () => {
    const made = await lib(both)
    const fix = job(made, reorder)
    await runFix(db, fix, options)
    await appendFile(made.path, "upgraded by something else")

    await expect(restore(db, fix.id)).rejects.toThrow(/changed/)
    expect(await recycled(made.root)).toHaveLength(1)
  })

  test("confirming a fix removes the kept original", async () => {
    const made = await lib(both)
    const fix = job(made, reorder)
    const result = await runFix(db, fix, options)

    await discardOriginal(db, fix.id)

    expect(await exists(result.recyclePath!)).toBe(false)
    expect(await exists(join(made.root, ".doctarr-recycle"))).toBe(false)
    await expect(restore(db, fix.id)).rejects.toThrow()
  })

  test("a second fix of the same file on the same day keeps both originals", async () => {
    const made = await lib(both)
    await runFix(db, job(made, reorder), options)
    await age(made.path)
    const again = await runFix(db, job(made, reorder), options)

    expect(again.error).toBeUndefined()
    expect(await recycled(made.root)).toHaveLength(2)
  })
})

describe("a fix that must not happen", () => {
  async function untouched(made: { root: string; path: string }, original: string) {
    expect(await sha256(made.path)).toBe(original)
    expect(await recycled(made.root)).toEqual([])
    expect(await leftovers(made.path)).toBe(false)
  }

  test("corrupt output is thrown away", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)

    const result = await runFix(db, job(made, reorder), {
      ...options,
      onStep: (step, tmp) => (step === "built" ? truncate(tmp!) : undefined),
    })

    expect(result.ok).toBe(false)
    expect(result.checks.some((check) => !check.ok)).toBe(true)
    await untouched(made, original)
  })

  test("output with re-encoded video is thrown away", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)

    const result = await runFix(db, job(made, reorder), {
      ...options,
      onStep: async (step, tmp) => {
        if (step !== "built") return
        await ffmpeg("-i", made.path, "-map", "0:0", "-map", "0:2", "-map", "0:1", "-map", "0:3", "-map", "0:4",
          "-c", "copy", "-c:v", "mpeg4", "-q:v", "12", "-disposition:a:0", "default", "-disposition:a:1", "0", "-f", "matroska", tmp!)
      },
    })

    expect(result.ok).toBe(false)
    expect(result.checks.find((check) => check.id === "video")?.ok).toBe(false)
    await untouched(made, original)
  })

  test("output missing a subtitle track is thrown away", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)

    const result = await runFix(db, job(made, reorder), {
      ...options,
      onStep: async (step, tmp) => {
        if (step !== "built") return
        await ffmpeg("-i", made.path, "-map", "0:0", "-map", "0:2", "-map", "0:1", "-map", "0:4",
          "-c", "copy", "-disposition:a:0", "default", "-disposition:a:1", "0", "-f", "matroska", tmp!)
      },
    })

    expect(result.ok).toBe(false)
    expect(result.checks.find((check) => check.id === "streams")?.ok).toBe(false)
    await untouched(made, original)
  })

  test("the original changing mid-job stops the swap", async () => {
    const made = await lib(both)

    const result = await runFix(db, job(made, reorder), {
      ...options,
      onStep: async (step) => {
        if (step !== "verified") return
        await appendFile(made.path, "replaced by an upgrade")
        await age(made.path, 1800)
      },
    })

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/changed/)
    expect(await recycled(made.root)).toEqual([])
    expect(await leftovers(made.path)).toBe(false)
  })

  test("refuses to start without enough free space", async () => {
    const made = await lib(both, tinyfs)
    const original = await sha256(made.path)
    const size = (await stat(made.path)).size
    const fs = await statfs(made.root)
    const filler = join(made.root, "filler.bin")
    await writeFile(filler, Buffer.alloc(Number(fs.bavail) * Number(fs.bsize) - Math.floor(size / 2)))

    const result = await runFix(db, job(made, reorder), options)

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/free space/)
    await untouched(made, original)
  })

  test("refuses a file that is still being written", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)
    const now = new Date()
    await utimes(made.path, now, now)

    const result = await runFix(db, job(made, reorder), options)

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/settled/)
    await untouched(made, original)
  })

  test("skips hardlinked files unless allowed", async () => {
    const made = await lib(both)
    const seed = join(made.root, "seed.mkv")
    await link(made.path, seed)
    const original = await sha256(made.path)

    const refused = await runFix(db, job(made, reorder), options)
    expect(refused.ok).toBe(false)
    expect(refused.error).toMatch(/hardlink/)
    await untouched(made, original)

    const allowed = await runFix(db, job(made, reorder), { ...options, allowHardlinks: true })
    expect(allowed.error).toBeUndefined()
    expect(await sha256(seed)).toBe(original)
  })

  test("refuses a plan that no longer matches the file", async () => {
    const made = await lib(lossless)
    const original = await sha256(made.path)

    const result = await runFix(db, job(made, reorder), options)

    expect(result.ok).toBe(false)
    await untouched(made, original)
  })
})

describe("a crash", () => {
  async function crashAt(step: string, made: { root: string; path: string }, id: number) {
    const child = Bun.spawn(
      ["bun", join(import.meta.dir, "crash.ts"), db.filename, String(id), made.root, made.path, JSON.stringify(reorder), step],
      { stdout: "inherit", stderr: "inherit" },
    )
    await child.exited
    expect(child.signalCode).toBe("SIGKILL")
  }

  test("between recycling the original and renaming the new file is repaired on startup", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)
    const id = nextJob++
    await crashAt("recycled", made, id)
    expect(await exists(made.path)).toBe(false)
    expect(await recycled(made.root)).toHaveLength(1)

    const repaired = await repair(db)

    expect(repaired).toContainEqual(expect.objectContaining({ jobId: id, outcome: "failed" }))
    expect(await sha256(made.path)).toBe(original)
    expect(await recycled(made.root)).toEqual([])
    expect(await leftovers(made.path)).toBe(false)
    expect(await repair(db)).toEqual([])
  })

  test("after the build leaves no partial file behind", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)
    const id = nextJob++
    await crashAt("built", made, id)
    expect(await leftovers(made.path)).toBe(true)

    const repaired = await repair(db)

    expect(repaired).toContainEqual(expect.objectContaining({ jobId: id, outcome: "failed" }))
    expect(await sha256(made.path)).toBe(original)
    expect(await leftovers(made.path)).toBe(false)
  })

  test("right after the swap keeps the fixed file and the original in the bin", async () => {
    const made = await lib(both)
    const original = await sha256(made.path)
    const id = nextJob++
    await crashAt("swapped", made, id)

    const repaired = await repair(db)

    expect(repaired).toContainEqual(expect.objectContaining({ jobId: id, outcome: "completed" }))
    expect((await probe(made.path)).streams[1]!.codec).toBe("eac3")
    await restore(db, id)
    expect(await sha256(made.path)).toBe(original)
  })
})

describe("flag edits in place", () => {
  test("change the default track and can be reversed", async () => {
    const made = await lib(flagged)
    const inode = (await stat(made.path)).ino
    const plan: FixPlan = {
      kind: "flags",
      tracks: [
        { source: 1, default: true, forced: false },
        { source: 2, default: false, forced: false },
      ],
    }
    const fix = job(made, plan)

    const result = await runFix(db, fix, options)

    expect(result.error).toBeUndefined()
    expect((await stat(made.path)).ino).toBe(inode)
    let audio = (await probe(made.path)).streams.filter((s) => s.type === "audio")
    expect(audio.map((s) => [s.default, s.forced])).toEqual([[true, false], [false, false]])

    await restore(db, fix.id)

    audio = (await probe(made.path)).streams.filter((s) => s.type === "audio")
    expect(audio.map((s) => [s.default, s.forced])).toEqual([[false, false], [true, true]])
  })

  test("are refused on hardlinked files", async () => {
    const made = await lib(flagged)
    await link(made.path, join(made.root, "seed.mkv"))
    const original = await sha256(made.path)

    const result = await runFix(
      db,
      job(made, { kind: "flags", tracks: [{ source: 1, default: true, forced: false }] }),
      options,
    )

    expect(result.ok).toBe(false)
    expect(await sha256(made.path)).toBe(original)
  })
})
