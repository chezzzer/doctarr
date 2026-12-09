import { existsSync } from "node:fs"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import fastifyStatic from "@fastify/static"
import websocket from "@fastify/websocket"
import { Cron } from "croner"
import Fastify, { LogController, type FastifyReply } from "fastify"
import pretty from "pino-pretty"
import { registerApi } from "./api/index.ts"
import type { Status } from "./api/types.ts"
import { createViews } from "./api/views.ts"
import type { Config } from "./config.ts"
import { openDb, setSetting, setting } from "./db/index.ts"
import { createBus } from "./events/index.ts"
import { run } from "./exec.ts"
import { createJobs, type Jobs } from "./jobs/index.ts"
import { createScanner } from "./scanner/index.ts"
import { registerWs } from "./ws/index.ts"

async function toolVersion(cmd: string[], pattern: RegExp) {
  const result = await run(cmd).catch(() => undefined)
  return pattern.exec(result?.stdout ?? "")?.[1] ?? "not found"
}

export async function createApp(config: Config) {
  await mkdir(config.configDir, { recursive: true })
  const db = openDb(join(config.configDir, "doctarr.db"))
  if (!setting<string | undefined>(db, "apiKey", undefined)) setSetting(db, "apiKey", crypto.randomUUID().replaceAll("-", ""))
  const apiKey = setting(db, "apiKey", "")

  const stream = pretty({ colorize: false, sync: true, translateTime: "SYS:yyyy-mm-dd HH:MM:ss", ignore: "pid,hostname" })
  const logController = new LogController({ disableRequestLogging: true })
  const app = Fastify({ logger: config.log ? { level: "info", stream } : false, logController })
  const bus = createBus(db)
  let jobs: Jobs
  const scanner = createScanner({ db, bus, settleMs: config.settleMs, busy: (path) => jobs.busy(path), log: app.log })
  jobs = createJobs({ db, bus, scanner, options: config, log: app.log })
  const views = createViews({ db, scanner, jobs })

  const status: Status = {
    version: config.version,
    urlBase: config.urlBase,
    startedAt: Date.now(),
    ffmpeg: await toolVersion(["ffmpeg", "-version"], /ffmpeg version (\S+)/),
    mkvpropedit: await toolVersion(["mkvpropedit", "--version"], /mkvpropedit v(\S+)/),
    user: process.getuid?.() ?? 0,
    group: process.getgid?.() ?? 0,
    settleSeconds: config.settleMs / 1000,
  }

  await app.register(websocket)
  await app.register(
    async (site) => {
      site.get("/ping", () => ({ status: "OK" }))
      // The dashboard reads its key from here, the way arr apps do. There is no login yet, so anyone who can open the page can too.
      site.get("/initialize.json", () => ({ apiKey, urlBase: config.urlBase, version: config.version }))
      registerWs(site, bus, apiKey, config.version)

      await site.register(
        async (api) => {
          api.addHook("onRequest", async (request, reply) => {
            const given = request.headers["x-api-key"] ?? (request.query as { apikey?: string }).apikey
            if (given !== apiKey) return reply.code(401).send({ message: "Unauthorized" })
          })
          registerApi(api, { db, bus, scanner, jobs, views, status, configDir: config.configDir })
        },
        { prefix: "/api/v1" },
      )

      if (!existsSync(join(config.webDir, "index.html"))) return
      const page = (await readFile(join(config.webDir, "index.html"), "utf8")).replace('<base href="/" />', `<base href="${config.urlBase}/" />`)
      await site.register(fastifyStatic, {
        root: config.webDir,
        index: false,
        setHeaders(response, path) {
          if (path.includes("/assets/")) response.header("cache-control", "public, max-age=31536000, immutable")
        },
      })
      const sendPage = (reply: FastifyReply) => reply.header("cache-control", "no-cache").type("text/html").send(page)
      // The static plugin answers a folder with 403, so the front page gets its own route.
      site.get("/", (_request, reply) => sendPage(reply))
      site.get("/index.html", (_request, reply) => reply.redirect(`${config.urlBase}/`))
      site.setNotFoundHandler((request, reply) => {
        const api = request.url.startsWith(`${config.urlBase}/api/`)
        if (request.method !== "GET" || api) return reply.code(404).send({ message: "Not found" })
        return sendPage(reply)
      })
    },
    { prefix: config.urlBase },
  )
  if (config.urlBase) app.get("/", (_request, reply) => reply.redirect(`${config.urlBase}/`))

  let nightly: Cron | undefined

  return {
    app,
    db,
    scanner,
    jobs,
    apiKey,
    async start() {
      await jobs.recover()
      await jobs.purge()
      if (config.watch) scanner.start()
      jobs.resume()
      nightly = new Cron("0 3 * * *", () => {
        scanner.scanAll()
        jobs.purge()
      })
      return app.listen({ port: config.port, host: "0.0.0.0" })
    },
    async stop() {
      nightly?.stop()
      await jobs.stop()
      await scanner.stop()
      await app.close()
      db.close()
    },
  }
}

export type App = Awaited<ReturnType<typeof createApp>>
