import { extname } from "node:path"
import { isMatroska, type FixPlan, type OutputStream } from "../pipeline/plan.ts"
import type { Probe, Stream } from "../probe/ffprobe.ts"
import { plays, type DeviceProfile } from "../profiles/index.ts"

export type Severity = "error" | "warning" | "info"

export type Context = { profile: DeviceProfile; language: string; path: string }

export type Finding = { severity: Severity; title: string; detail: string }

// What a fix will do, in words, next to the plan the pipeline runs.
export type Proposal = { plan: FixPlan; summary: string }

export type Rule = {
  id: string
  name: string
  description: string
  detect(probe: Probe, ctx: Context): Finding | undefined
  plan?(probe: Probe, ctx: Context): Proposal | undefined
}

const codecNames: Record<string, string> = {
  truehd: "Dolby TrueHD",
  mlp: "MLP",
  dts: "DTS",
  ac3: "Dolby Digital",
  eac3: "Dolby Digital Plus",
  aac: "AAC",
  flac: "FLAC",
  opus: "Opus",
  vorbis: "Vorbis",
  mp3: "MP3",
  mp2: "MP2",
  alac: "Apple Lossless",
}

const layouts: Record<number, string> = { 1: "1.0", 2: "2.0", 3: "2.1", 6: "5.1", 7: "6.1", 8: "7.1" }
const layout = (channels?: number) => (channels ? (layouts[channels] ?? `${channels} channel`) : "")

export function describe(stream: Stream) {
  let name = codecNames[stream.codec] ?? (stream.codec.startsWith("pcm_") ? "PCM" : stream.codec.toUpperCase())
  if (stream.codec === "dts" && stream.profile && stream.profile !== "DTS") name = stream.profile
  if (stream.codec === "truehd" && /atmos/i.test(stream.profile ?? "")) name += " Atmos"
  return [name, layout(stream.channels)].filter(Boolean).join(" ")
}

const audioOf = (probe: Probe) => probe.streams.filter((s) => s.type === "audio")
const editable = (probe: Probe, path: string) => isMatroska(probe) && extname(path).toLowerCase() === ".mkv"
const lossless = (s: Stream) => ["truehd", "mlp", "flac", "alac"].includes(s.codec) || s.codec.startsWith("pcm_") || /DTS-HD MA/.test(s.profile ?? "")

// The first audio track is what the file was made around, so a stand-in must match its language,
// not be a commentary, and not drop surround sound.
function standIn(audio: Stream[], profile: DeviceProfile) {
  const [first] = audio
  return audio
    .filter((s) => plays(profile, s.codec) && !s.commentary && s.language === first!.language)
    .filter((s) => (s.channels ?? 0) >= Math.min(first!.channels ?? 0, 6))
    .sort((a, b) => (b.channels ?? 0) - (a.channels ?? 0))[0]
}

function encodeSource(audio: Stream[]) {
  const [first] = audio
  const main = audio.filter((s) => !s.commentary && s.language === first!.language)
  const score = (s: Stream) => (lossless(s) ? 100 : 0) + (s.channels ?? 0)
  return [...(main.length ? main : audio)].sort((a, b) => score(b) - score(a))[0]!
}

// Rebuilds the stream list with the audio tracks replaced by `tracks`, in the slot the audio had.
function withAudio(probe: Probe, tracks: OutputStream[]): OutputStream[] {
  const slot = probe.streams.findIndex((s) => s.type === "audio")
  const others = probe.streams.filter((s) => s.type !== "audio")
  const before = others.filter((s) => s.index < slot).map((s) => ({ source: s.index }))
  const after = others.filter((s) => s.index > slot).map((s) => ({ source: s.index }))
  return [...before, ...tracks, ...after]
}

const firstTrack: Rule = {
  id: "audio-first-track-incompatible",
  name: "First audio track can't be played",
  description: "The first audio track is in a format the device can't play, so it is converted on the fly and playback can stall.",

  detect(probe, { profile }) {
    const audio = audioOf(probe)
    if (!audio.length) return
    const fine = profile.audio.firstTrackOnly ? plays(profile, audio[0]!.codec) : audio.some((s) => plays(profile, s.codec))
    if (fine) return
    const what = describe(audio[0]!)
    if (!profile.audio.firstTrackOnly) {
      return {
        severity: "error",
        title: `${profile.subject} can't play any of this file's audio tracks`,
        detail: `The audio is ${what}. It has to be converted while the file plays, which can stall or stutter.`,
      }
    }
    return {
      severity: "error",
      title: `${profile.subject} can't play this file's first audio track`,
      detail: `The first audio track is ${what}. ${profile.subject} only play a file untouched when its first audio track is one they support. Otherwise the audio is converted while it plays, and that is where playback stalls.`,
    }
  },

  plan(probe, { profile, path }) {
    if (!editable(probe, path)) return
    const audio = audioOf(probe)
    const rest = (lead: Stream | undefined) => audio.filter((s) => s !== lead).map((s) => ({ source: s.index, default: false }))

    const lead = standIn(audio, profile)
    if (lead) {
      return {
        plan: { kind: "rewrite", streams: withAudio(probe, [{ source: lead.index, default: true }, ...rest(lead)]) },
        summary: `Move the ${describe(lead)} track to the front. Nothing is re-encoded.`,
      }
    }

    const source = encodeSource(audio)
    const channels = Math.min(source.channels ?? 2, 6)
    const bitrate = channels >= 5 ? "640k" : channels >= 3 ? "448k" : channels === 2 ? "256k" : "128k"
    const { codec, name } = profile.compatibilityTrack
    const title = `${name} ${layout(channels)} (compatibility)`
    const encode = { codec, bitrate, title, ...((source.channels ?? 0) > 6 && { channels: 6 }) }
    return {
      plan: { kind: "rewrite", streams: withAudio(probe, [{ source: source.index, default: true, encode }, ...rest(undefined)]) },
      summary: `Add a ${name} ${layout(channels)} track made from the ${describe(source)} track and put it first. The original audio stays as the next track.`,
    }
  },
}

const defaultFlag: Rule = {
  id: "audio-default-flag",
  name: "Default audio flag on an unplayable track",
  description: "The file marks a track the device can't play as its default audio, so players pick it first.",

  detect(probe, { profile }) {
    const audio = audioOf(probe)
    const playable = audio.filter((s) => plays(profile, s.codec))
    if (!playable.length || (profile.audio.firstTrackOnly && playable[0] !== audio[0])) return
    const wrong = audio.find((s) => s.default && !plays(profile, s.codec))
    if (!wrong) return
    return {
      severity: "warning",
      title: `The default audio track is one ${profile.subject} can't play`,
      detail: `The ${describe(wrong)} track is flagged as the default, so players choose it over the ${describe(playable[0]!)} track that would play untouched.`,
    }
  },

  plan(probe, { profile, path }) {
    if (!editable(probe, path)) return
    const audio = audioOf(probe)
    const target = audio.find((s) => plays(profile, s.codec))!
    const cleared = audio.filter((s) => s.default && !plays(profile, s.codec))
    return {
      plan: {
        kind: "flags",
        tracks: [
          { source: target.index, default: true, forced: false },
          ...cleared.map((s) => ({ source: s.index, default: false, forced: false })),
        ],
      },
      summary: `Make the ${describe(target)} track the default. Only the flags change, the file is not rewritten.`,
    }
  },
}

const variants: Record<string, string> = {
  en: "eng", fr: "fra", fre: "fra", de: "deu", ger: "deu", es: "spa", it: "ita", ja: "jpn", ko: "kor",
  zh: "zho", chi: "zho", nl: "nld", dut: "nld", pt: "por", ru: "rus", sv: "swe", da: "dan", no: "nor",
  fi: "fin", pl: "pol", cs: "ces", cze: "ces", el: "ell", gre: "ell", tr: "tur", hi: "hin", mi: "mri", mao: "mri",
}
const language = (code: string) => variants[code.toLowerCase()] ?? code.toLowerCase()

const preferredLanguage: Rule = {
  id: "audio-no-preferred-language",
  name: "No audio in your language",
  description: "None of the audio tracks is tagged with the root folder's language.",

  detect(probe, ctx) {
    const tagged = audioOf(probe)
      .map((s) => s.language)
      .filter((code): code is string => !!code && code !== "und")
      .map(language)
    if (!tagged.length || tagged.includes(language(ctx.language))) return
    return {
      severity: "info",
      title: "No audio track in your language",
      detail: `The audio is tagged ${[...new Set(tagged)].join(", ")} and this root folder expects ${language(ctx.language)}. This usually needs a different release.`,
    }
  },
}

export const rules: Rule[] = [firstTrack, defaultFlag, preferredLanguage]
