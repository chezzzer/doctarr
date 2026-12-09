import { readFile } from "node:fs/promises"

export async function run(cmd: string[]) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

export type Progress = { seconds: number; bytes: number; speed: number }

type FfmpegOptions = {
  background?: boolean
  memoryLimitMb?: number
  signal?: AbortSignal
  onProgress?: (progress: Progress) => void
}

const progressKey = /^(frame|fps|stream_\d+_\d+_q|bitrate|total_size|out_time_us|out_time_ms|out_time|dup_frames|drop_frames|speed|progress)=(.*)$/

// Runs ffmpeg with progress on stderr, so stdout stays free for data such as stream hashes.
// Returns the error lines ffmpeg printed, with repeats expanded into a count.
export async function ffmpeg(args: string[], options: FfmpegOptions = {}) {
  const prefix = options.background ? ["nice", "-n", "19", "ionice", "-c", "3"] : []
  const cmd = [...prefix, "ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-nostats", "-progress", "pipe:2", ...args]
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" })

  let stopped: "cancelled" | "memory" | undefined
  const stop = (why: typeof stopped) => {
    stopped ??= why
    proc.kill("SIGKILL")
  }
  const onAbort = () => stop("cancelled")
  options.signal?.addEventListener("abort", onAbort, { once: true })
  if (options.signal?.aborted) onAbort()

  const limit = options.memoryLimitMb
  const watchdog = limit
    ? setInterval(async () => {
        const status = await readFile(`/proc/${proc.pid}/status`, "utf8").catch(() => "")
        const rss = Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1] ?? 0) / 1024
        if (rss > limit) stop("memory")
      }, 2000)
    : undefined

  const errors: string[] = []
  let errorCount = 0
  const current: Record<string, string> = {}
  const onLine = (line: string) => {
    const match = progressKey.exec(line)
    if (!match) {
      if (!line.trim()) return
      const repeated = /Last message repeated (\d+) times/.exec(line)
      errorCount += repeated ? Number(repeated[1]) : 1
      if (errors.length < 200) errors.push(line)
      return
    }
    current[match[1]!] = match[2]!
    if (match[1] !== "progress") return
    options.onProgress?.({
      seconds: Number(current.out_time_us ?? 0) / 1e6 || 0,
      bytes: Number(current.total_size ?? 0) || 0,
      speed: Number.parseFloat(current.speed ?? "0") || 0,
    })
  }

  const readErrors = (async () => {
    const decoder = new TextDecoder()
    let rest = ""
    for await (const chunk of proc.stderr) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split(/\r?\n/)
      rest = lines.pop() ?? ""
      lines.forEach(onLine)
    }
    if (rest) onLine(rest)
  })()

  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited, readErrors])
  clearInterval(watchdog)
  options.signal?.removeEventListener("abort", onAbort)

  return { code, stdout, errors, errorCount, stopped, command: cmd.map(quote).join(" ") }
}

function quote(arg: string) {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`
}
