import { useSyncExternalStore } from "react"

let now = Date.now()
const listeners = new Set<() => void>()

setInterval(() => {
  now = Date.now()
  listeners.forEach((listener) => listener())
}, 30_000)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

// Re-renders the caller every half minute, so "3 minutes ago" stays true while the page is open.
export const useNow = () => useSyncExternalStore(subscribe, () => now)
