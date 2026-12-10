import { resolve } from "node:path"
import { z } from "zod"

const blank = (value: unknown) => (value === "" ? undefined : value)
const number = (fallback: number) => z.preprocess(blank, z.coerce.number().min(0).default(fallback))
const text = (fallback: string) => z.preprocess(blank, z.string().default(fallback))

const env = z.object({
  PORT: number(3628),
  CONFIG_DIR: text("/config"),
  WEB_DIR: text(resolve(import.meta.dir, "../../web/dist")),
  URL_BASE: z.string().default(""),
  // A file is left alone until it has gone this long without changing. A day at most.
  SETTLE_SECONDS: z.preprocess(blank, z.coerce.number().min(0).max(86_400).default(300)),
  FFMPEG_THREADS: number(2),
  FFMPEG_MEMORY_MB: number(1024),
  DOCTARR_VERSION: text("dev"),
  // "none" turns the login off, for use behind a proxy that asks for a password itself.
  AUTH: z.preprocess(blank, z.enum(["login", "none"]).default("login")),
})

export function loadConfig(source: Record<string, string | undefined> = process.env) {
  const values = env.parse(source)
  const base = values.URL_BASE.trim().replace(/^\/+|\/+$/g, "")
  return {
    port: values.PORT,
    configDir: values.CONFIG_DIR,
    webDir: values.WEB_DIR,
    urlBase: base ? `/${base}` : "",
    settleMs: values.SETTLE_SECONDS * 1000,
    threads: Math.max(1, values.FFMPEG_THREADS),
    memoryLimitMb: values.FFMPEG_MEMORY_MB,
    version: values.DOCTARR_VERSION,
    auth: values.AUTH,
    watch: true,
    log: true,
    // A notification goes out once nothing new has happened for this long.
    notifyQuietMs: 60_000,
  }
}

export type Config = ReturnType<typeof loadConfig>
