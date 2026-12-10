import { existsSync } from "node:fs"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import fastifyStatic from "@fastify/static"
import websocket from "@fastify/websocket"
import { Cron } from "croner"
import Fastify, { LogController, type FastifyReply, type FastifyRequest } from "fastify"
import pretty from "pino-pretty"
import { registerApi } from "./api/index.ts"
import type { Initialize, Status } from "./api/types.ts"
import { createViews } from "./api/views.ts"
import { addressHeader, openAuth } from "./auth/index.ts"
import { createAutomatic } from "./automatic/index.ts"
import { createBin } from "./bin/index.ts"
import { createConnections } from "./connections/index.ts"
import type { Config } from "./config.ts"
import { openDb, setSetting, setting } from "./db/index.ts"
import { createBus } from "./events/index.ts"
import { run } from "./exec.ts"
import { createJobs, type Jobs } from "./jobs/index.ts"
import { createNotifications } from "./notify/index.ts"
import { createScanner } from "./scanner/index.ts"
import { createUntracked } from "./untracked/index.ts"
import { registerWs } from "./ws/index.ts"

async function toolVersion(cmd: string[], pattern: RegExp) {
  const result = await run(cmd).catch(() => undefined)
  return pattern.exec(result?.stdout ?? "")?.[1] ?? "not found"
}

// A request's headers in the form the login library reads, with the caller's address as this server saw it.
function headersOf(request: FastifyRequest) {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined && name !== "content-length") headers.set(name, Array.isArray(value) ? value.join(", ") : value)
  }
  headers.set(addressHeader, request.ip)
  return headers
}

// A browser says which page a request came from. A signed-in browser is only listened to when that page is this app,
// so another site open in the same browser can't use the session.
function ownPage(request: FastifyRequest) {
  const origin = request.headers.origin
  if (!origin) return true
  const host = URL.parse(origin)?.host
  return !!host && [request.headers.host, request.headers["x-forwarded-host"]].flat().includes(host)
}

export async function createApp(config: Config) {
  await mkdir(config.configDir, { recursive: true })
  const path = join(config.configDir, "doctarr.db")
  const db = openDb(path)
  if (!setting<string | undefined>(db, "apiKey", undefined)) setSetting(db, "apiKey", crypto.randomUUID().replaceAll("-", ""))
  const apiKey = setting(db, "apiKey", "")

  const stream = pretty({ colorize: false, sync: true, translateTime: "SYS:yyyy-mm-dd HH:MM:ss", ignore: "pid,hostname" })
  const logController = new LogController({ disableRequestLogging: true })
  const app = Fastify({ logger: config.log ? { level: "info", stream } : false, logController })
  const auth = await openAuth(db, path, config.urlBase, (message) => app.log.warn(message))
  const bus = createBus(db)
  let jobs: Jobs
  const scanner = createScanner({ db, bus, settleMs: config.settleMs, busy: (path) => jobs.busy(path), log: app.log })
  jobs = createJobs({ db, bus, scanner, options: config, log: app.log })
  const views = createViews({ db, scanner, jobs })
  const connections = createConnections({ db })
  const untracked = createUntracked({ db, connections })
  const bin = createBin({ db, bus, jobs, untracked, log: app.log })
  const notifications = createNotifications({ db, bus, scanner, log: app.log, quietMs: config.notifyQuietMs })
  const automatic = createAutomatic({ db, bus, jobs, log: app.log })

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

  const open = config.auth === "none"
  // With the login turned off, a browser on the dashboard's own page counts as signed in.
  const signedIn = async (request: FastifyRequest) => ownPage(request) && (open || !!(await auth.session(headersOf(request))))

  // A script sends the API key. The dashboard sends the cookie it got when someone signed in.
  async function allowed(request: FastifyRequest) {
    const given = request.headers["x-api-key"] ?? (request.query as { apikey?: string }).apikey
    return given === apiKey || signedIn(request)
  }

  await app.register(websocket)
  await app.register(
    async (site) => {
      site.get("/ping", () => ({ status: "OK" }))

      // What the dashboard needs before anyone has signed in.
      site.get(
        "/initialize.json",
        async (request): Promise<Initialize> => ({
          urlBase: config.urlBase,
          version: config.version,
          login: !open,
          account: open || !!(await auth.account()),
          signedIn: await signedIn(request),
        }),
      )

      // Sign in, sign out and change password are the login library's own routes.
      site.route({
        method: ["GET", "POST"],
        url: "/api/auth/*",
        async handler(request, reply) {
          const https = request.headers["x-forwarded-proto"] === "https"
          const response = await auth.handler(
            new Request(`${https ? "https" : "http"}://${request.headers.host}${request.url}`, {
              method: request.method,
              headers: headersOf(request),
              body: request.method === "GET" || request.body === undefined ? undefined : JSON.stringify(request.body),
            }),
          )
          if (response.status === 401 && request.url.includes("/sign-in/")) app.log.warn(`A sign-in from ${request.ip} was refused`)
          reply.code(response.status)
          response.headers.forEach((value, name) => name !== "set-cookie" && reply.header(name, value))
          const cookies = response.headers.getSetCookie()
          if (cookies.length) reply.header("set-cookie", https ? cookies.map((cookie) => `${cookie}; Secure`) : cookies)
          return reply.send(await response.text())
        },
      })

      registerWs(site, bus, allowed, config.version)

      await site.register(
        async (api) => {
          api.addHook("onRequest", async (request, reply) => {
            if (!(await allowed(request))) return reply.code(401).send({ message: "Unauthorized" })
          })
          registerApi(api, { db, bus, scanner, jobs, views, connections, untracked, bin, automatic, notifications, status, auth, apiKey, configDir: config.configDir })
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
    auth,
    scanner,
    jobs,
    automatic,
    notifications,
    apiKey,
    async start() {
      await jobs.recover()
      await bin.recover()
      await jobs.purge()
      await bin.purge()
      if (config.watch) scanner.start()
      jobs.resume()
      // Only now, so a fix left over from the last run counts before another is started.
      automatic.start()
      nightly = new Cron("0 3 * * *", () => {
        scanner.scanAll()
        jobs.purge()
        bin.purge()
      })
      const address = await app.listen({ port: config.port, host: "0.0.0.0" })
      if (!open && !(await auth.account())) {
        app.log.warn("No password is set yet, so nobody can sign in. Set one with: docker exec -it doctarr doctarr password")
      }
      return address
    },
    async stop() {
      nightly?.stop()
      await notifications.stop()
      await automatic.stop()
      await jobs.stop()
      await scanner.stop()
      await app.close()
      auth.close()
      db.close()
    },
  }
}

export type App = Awaited<ReturnType<typeof createApp>>
