import { expect, test } from "bun:test"
import { ffmpeg } from "../server/src/exec.ts"

const slow = ["-re", "-f", "lavfi", "-i", "testsrc=duration=60", "-f", "null", "-"]

test("ffmpeg is stopped when it goes over its memory limit", async () => {
  const result = await ffmpeg(slow, { background: true, memoryLimitMb: 1 })
  expect(result.stopped).toBe("memory")
})

test("ffmpeg is stopped when the fix is cancelled", async () => {
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 500)
  const result = await ffmpeg(slow, { background: true, signal: abort.signal })
  expect(result.stopped).toBe("cancelled")
})
