import generic from "./generic.json"
import lgNoDts from "./lg-webos-no-dts.json"
import lg from "./lg-webos.json"
import roku from "./roku.json"
import samsung from "./samsung-tizen.json"

export type DeviceProfile = {
  id: string
  name: string
  // Plural noun used to start sentences, e.g. "Samsung TVs can't play..."
  subject: string
  summary: string
  audio: { playable: string[]; firstTrackOnly: boolean }
  compatibilityTrack: { codec: string; name: string }
  // Where the list of what the device plays comes from. A codec the maker's page doesn't settle is left as playable,
  // so a profile only ever flags what its sources say the device can't decode.
  sources: { url: string; says: string }[]
}

export const profiles: DeviceProfile[] = [generic, samsung, lg, lgNoDts, roku]

export const profileById = (id: string) => profiles.find((p) => p.id === id) ?? generic

export const plays = (profile: DeviceProfile, codec: string) =>
  profile.audio.playable.includes(codec.startsWith("pcm_") ? "pcm" : codec)
