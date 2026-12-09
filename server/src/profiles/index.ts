import generic from "./generic.json"
import samsung from "./samsung-tizen.json"

export type DeviceProfile = {
  id: string
  name: string
  // Plural noun used to start sentences, e.g. "Samsung TVs can't play..."
  subject: string
  summary: string
  audio: { playable: string[]; firstTrackOnly: boolean }
  compatibilityTrack: { codec: string; name: string }
}

export const profiles: DeviceProfile[] = [generic, samsung]

export const profileById = (id: string) => profiles.find((p) => p.id === id) ?? generic

export const plays = (profile: DeviceProfile, codec: string) =>
  profile.audio.playable.includes(codec.startsWith("pcm_") ? "pcm" : codec)
