import { formatDistanceToNowStrict } from "date-fns"
import prettyBytes from "pretty-bytes"

export const bytes = (value: number) => prettyBytes(value, { maximumFractionDigits: 1 })

export const speed = (bytesPerSecond: number) => `${prettyBytes(bytesPerSecond, { maximumFractionDigits: 0 })}/s`

// How long ago, short enough for the end of a row: "just now", "33 min ago", "5 h ago", "3 d ago".
export function ago(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`
  return `${Math.floor(minutes / (60 * 24))} d ago`
}

export const until = (at: number) => formatDistanceToNowStrict(at)

// A length of time someone has to wait, rounded the way a person would say it.
export function wait(seconds: number) {
  if (seconds < 50) return "under a minute"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = Math.round((minutes % 60) / 5) * 5
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

// The same, for the middle of a sentence: "takes about 5 min", "takes under a minute".
export const about = (seconds: number) => (seconds < 50 ? wait(seconds) : `about ${wait(seconds)}`)

export function runtime(seconds: number) {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return `${Math.round(seconds)} s`
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`
}

export const count = (n: number, word: string, plural = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : plural}`

const ordinals = ["1st", "2nd", "3rd"]
export const ordinal = (n: number) => ordinals[n - 1] ?? `${n}th`
