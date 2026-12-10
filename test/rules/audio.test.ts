import { beforeAll, describe, expect, test } from "bun:test"
import { canonical, languageName } from "../../server/src/languages.ts"
import { probe, type Probe } from "../../server/src/probe/ffprobe.ts"
import { profileById, profiles } from "../../server/src/profiles/index.ts"
import { evaluate } from "../../server/src/rules/index.ts"
import { fixture, type Audio } from "../fixtures.ts"

const samsung = profileById("samsung-tizen")
const generic = profileById("generic")

async function check(name: string, audio: Audio[], options: { profile?: typeof samsung; language?: string; container?: "mkv" | "mp4" } = {}) {
  const path = await fixture(name, audio, { subtitles: options.container !== "mp4", container: options.container })
  const found = evaluate(await probe(path), { profile: options.profile ?? samsung, language: options.language ?? "eng", path })
  return Object.fromEntries(found.map((issue) => [issue.rule, issue]))
}

const first = "audio-first-track-incompatible"
const flag = "audio-default-flag"
const lang = "audio-no-preferred-language"

describe("audio-first-track-incompatible", () => {
  test("moves an existing playable track to the front", async () => {
    const found = await check("rule-truehd-eac3", [{ codec: "truehd", default: true }, { codec: "eac3" }])
    expect(found[first]).toMatchObject({ severity: "error", title: "Samsung TVs can't play this file's first audio track" })
    expect(found[first]!.detail).toContain("Dolby TrueHD 5.1")
    expect(found[first]!.proposal!.plan).toEqual({
      kind: "rewrite",
      streams: [{ source: 0 }, { source: 2, default: true }, { source: 1, default: false }, { source: 3 }],
    })
    expect(found[first]!.proposal!.summary).toContain("Nothing is re-encoded")
    expect(found[flag]).toBeUndefined()
  })

  test("adds a Dolby Digital Plus track when only lossless audio exists", async () => {
    for (const codec of ["truehd", "dts"] as const) {
      const found = await check(`rule-${codec}-only`, [{ codec }])
      expect(found[first]!.proposal!.plan).toEqual({
        kind: "rewrite",
        streams: [
          { source: 0 },
          { source: 1, default: true, encode: { codec: "eac3", bitrate: "640k", title: "Dolby Digital Plus 5.1 (compatibility)" } },
          { source: 1, default: false },
          { source: 2 },
        ],
      })
    }
  })

  test("keeps a stereo source stereo", async () => {
    const found = await check("rule-dts-stereo", [{ codec: "dts", channels: 2 }])
    const streams = (found[first]!.proposal!.plan as { streams: { encode?: object }[] }).streams
    expect(streams[1]!.encode).toEqual({ codec: "eac3", bitrate: "256k", title: "Dolby Digital Plus 2.0 (compatibility)" })
  })

  test("does not promote a commentary, a stereo downmix or another language", async () => {
    const cases: Record<string, Audio> = {
      commentary: { codec: "ac3", title: "Director's Commentary" },
      stereo: { codec: "ac3", channels: 2 },
      french: { codec: "ac3", language: "fra" },
    }
    for (const [name, second] of Object.entries(cases)) {
      const found = await check(`rule-truehd-${name}`, [{ codec: "truehd" }, second])
      const streams = (found[first]!.proposal!.plan as { streams: { source: number; encode?: object }[] }).streams
      expect(streams.map((s) => s.source)).toEqual([0, 1, 1, 2, 3])
      expect(streams[1]!.encode).toBeDefined()
    }
  })

  test("leaves a file alone when the first track already plays", async () => {
    const found = await check("rule-ac3-truehd", [{ codec: "ac3", default: true }, { codec: "truehd" }])
    expect(found).toEqual({})
  })

  test("reports files it cannot rewrite without offering a fix", async () => {
    const found = await check("rule-dts-mp4", [{ codec: "dts" }], { container: "mp4" })
    expect(found[first]).toBeDefined()
    expect(found[first]!.proposal).toBeUndefined()
  })

  test("the generic profile accepts lossless audio", async () => {
    expect(await check("rule-truehd-only", [{ codec: "truehd" }], { profile: generic })).toEqual({})
  })
})

describe("device profiles", () => {
  const lg = profileById("lg-webos")
  const lgNoDts = profileById("lg-webos-no-dts")
  const roku = profileById("roku")

  test("every profile says where its list comes from, except the two that are not from a maker's page", () => {
    for (const profile of profiles) {
      expect(profile.sources.length > 0).toBe(!["generic", "samsung-tizen"].includes(profile.id))
      for (const source of profile.sources) expect(source.url).toStartWith("https://")
    }
    expect(new Set(profiles.map((profile) => profile.id)).size).toBe(profiles.length)
  })

  test("LG and Roku flag TrueHD, and add a Dolby Digital Plus track", async () => {
    for (const profile of [lg, lgNoDts, roku]) {
      const found = await check("rule-truehd-only", [{ codec: "truehd" }], { profile })
      expect(found[first]!.title).toBe(`${profile.subject} can't play any of this file's audio tracks`)
      const streams = (found[first]!.proposal!.plan as { streams: { source: number; encode?: { codec: string } }[] }).streams
      expect(streams[1]!.encode!.codec).toBe("eac3")
    }
  })

  test("DTS is flagged only where the device can't decode it", async () => {
    expect(await check("rule-dts-only", [{ codec: "dts" }], { profile: lg })).toEqual({})
    expect((await check("rule-dts-only", [{ codec: "dts" }], { profile: lgNoDts }))[first]).toBeDefined()
    expect((await check("rule-dts-only", [{ codec: "dts" }], { profile: roku }))[first]).toBeDefined()
  })

  test("a second track the device plays is enough, because only Samsung is tied to the first", async () => {
    for (const profile of [lg, lgNoDts, roku]) {
      expect(await check("rule-truehd-ac3", [{ codec: "truehd", default: true }, { codec: "ac3" }], { profile })).toEqual({ [flag]: expect.anything() })
      expect(await check("rule-ac3-truehd", [{ codec: "ac3", default: true }, { codec: "truehd" }], { profile })).toEqual({})
    }
  })
})

describe("audio-default-flag", () => {
  test("moves the default flag off a track the device can't play", async () => {
    const found = await check("rule-ac3-truehd-default", [{ codec: "ac3" }, { codec: "truehd", default: true, forced: true }])
    expect(found[first]).toBeUndefined()
    expect(found[flag]).toMatchObject({ severity: "warning" })
    expect(found[flag]!.proposal!.plan).toEqual({
      kind: "flags",
      tracks: [
        { source: 1, default: true, forced: false },
        { source: 2, default: false, forced: false },
      ],
    })
  })
})

describe("audio-no-preferred-language", () => {
  const french: Audio[] = [{ codec: "ac3", language: "fre", default: true }]

  test("reports a file with no track in the root folder's language", async () => {
    const found = await check("rule-french", french)
    expect(found[lang]).toMatchObject({ severity: "info" })
    expect(found[lang]!.detail).toStartWith("The audio is French and this root folder expects English.")
    expect(found[lang]!.proposal).toBeUndefined()
  })

  test("matches language codes across their variants", async () => {
    expect(await check("rule-french", french, { language: "fra" })).toEqual({})
    expect(await check("rule-french", french, { language: "fr" })).toEqual({})
    expect(["pt-BR", "PT", "por", "zh_TW", "chi", "nob", "tlh"].map(canonical)).toEqual(["por", "por", "por", "zho", "zho", "nor", "tlh"])
    expect([languageName("ger"), languageName("mi"), languageName("tlh")]).toEqual(["German", "Māori", "tlh"])
  })

  test("says nothing when the tracks are untagged", async () => {
    expect(await check("rule-untagged", [{ codec: "ac3", language: "und", default: true }])).toEqual({})
  })
})
