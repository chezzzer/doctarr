import { expect, test } from "bun:test"
import { quietFor } from "../server/src/settled.ts"

const now = Date.parse("2026-12-10T12:00:00Z")
const minute = 60_000
const year = 365 * 86_400_000

test("a file is quiet for as long as it has gone unmodified", () => {
  expect(quietFor({ mtimeMs: now - 10 * minute, ctimeMs: now - minute }, now)).toBe(10 * minute)
})

test("a modified time in the future is ignored in favour of when the file last changed on disk", () => {
  expect(quietFor({ mtimeMs: now + 71 * year, ctimeMs: now - 3 * minute }, now)).toBe(3 * minute)
})

test("times a little ahead of the clock count as just changed", () => {
  expect(quietFor({ mtimeMs: now + minute, ctimeMs: now + minute }, now)).toBe(0)
})

test("times far ahead of the clock count as settled, so the wait is never longer than the settle time", () => {
  expect(quietFor({ mtimeMs: now + 71 * year, ctimeMs: now + 71 * year }, now)).toBe(Infinity)
})
