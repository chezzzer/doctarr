import { formatDistanceToNowStrict } from "date-fns"
import prettyBytes from "pretty-bytes"

export const bytes = (value: number) => prettyBytes(value, { maximumFractionDigits: 1 })

export const speed = (bytesPerSecond: number) => `${prettyBytes(bytesPerSecond, { maximumFractionDigits: 0 })}/s`

export const ago = (at: number) => (Date.now() - at < 60_000 ? "just now" : formatDistanceToNowStrict(at, { addSuffix: true }))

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
