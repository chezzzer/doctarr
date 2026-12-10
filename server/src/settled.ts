const day = 86_400_000

// How long a file has gone without changing, in milliseconds.
// A modified time in the future says nothing about when the file was written: downloaders keep release dates,
// and some of those are wrong. The inode change time can't be set by hand, so it stands in.
export function quietFor(info: { mtimeMs: number; ctimeMs: number }, now = Date.now()) {
  const changed = info.mtimeMs <= now ? info.mtimeMs : info.ctimeMs
  if (changed <= now) return now - changed
  // Both times are ahead of the clock. A little is a file server whose clock runs fast, and it passes.
  // More than a day is a wrong clock somewhere, and waiting won't fix that.
  return changed - now > day ? Infinity : 0
}
