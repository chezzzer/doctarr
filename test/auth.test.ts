import { Database } from "bun:sqlite"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import type { Initialize } from "../server/src/api/types.ts"
import { createApp, type App } from "../server/src/app.ts"
import { loadConfig } from "../server/src/config.ts"
import { cleanup, scratch } from "./fixtures.ts"

const home = join(scratch, `auth-${crypto.randomUUID().slice(0, 8)}`)
const lan = "192.168.1.50:3628"
const email = "ryan@example.com"
const apps: App[] = []

let doctarr: App
let cookie: string

async function start(name: string, env: Record<string, string> = {}) {
  const config = loadConfig({ CONFIG_DIR: join(home, name), PORT: "0", WEB_DIR: join(home, "no-web"), ...env })
  const app = await createApp({ ...config, log: false, watch: false })
  apps.push(app)
  return app
}

// The password command, run the way it runs in the container.
async function command(name: string, args: string[], input = "", env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "server/src/cli.ts", ...args], {
    env: { ...process.env, CONFIG_DIR: join(home, name), ...env },
    stdin: new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { code, out, err }
}

type Call = { method?: "GET" | "POST" | "PUT"; body?: unknown; host?: string; origin?: string; cookie?: string; https?: boolean; from?: string }

function call(app: App, url: string, { method = "GET", body, host = lan, origin, cookie, https, from }: Call = {}) {
  return app.app.inject({
    method,
    url,
    remoteAddress: from,
    headers: {
      host,
      ...(origin && { origin }),
      ...(cookie && { cookie }),
      ...(https && { "x-forwarded-proto": "https" }),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    payload: body === undefined ? undefined : JSON.stringify(body),
  })
}

const signIn = (app: App, password: string, options: Call = {}, path = "") =>
  call(app, `${path}/api/auth/sign-in/email`, { method: "POST", body: { email, password }, origin: `http://${lan}`, ...options })

const cookiesOf = (response: { headers: Record<string, unknown> }) => [response.headers["set-cookie"] ?? []].flat().map(String)
const jar = (response: { headers: Record<string, unknown> }) =>
  cookiesOf(response)
    .map((line) => line.split(";")[0])
    .join("; ")

beforeAll(async () => {
  doctarr = await start("main")
  await doctarr.start()
})

afterAll(async () => {
  for (const app of apps) await app.stop()
  await cleanup(home)
})

test("before a password is set, the dashboard is told so and nothing is handed out", async () => {
  const init = (await call(doctarr, "/initialize.json")).json<Initialize & { apiKey?: string }>()
  expect(init).toMatchObject({ login: true, account: false, signedIn: false })
  expect(init.apiKey).toBeUndefined()
  expect((await call(doctarr, "/api/v1/overview")).statusCode).toBe(401)
  expect((await signIn(doctarr, "anything at all")).statusCode).toBe(401)
})

test("an account can't be made from the browser", async () => {
  const response = await call(doctarr, "/api/auth/sign-up/email", {
    method: "POST",
    origin: `http://${lan}`,
    body: { email: "someone@example.com", password: "password1234", name: "Someone" },
  })
  expect(response.statusCode).toBe(400)
  expect((await call(doctarr, "/initialize.json")).json<Initialize>().account).toBe(false)
})

test("the password command makes the account while the app is running", async () => {
  expect((await command("main", ["password", "--stdin"], "long enough\n")).err).toContain("--email")
  expect((await command("main", ["password", "--email", "nope", "--stdin"], "long enough\n")).err).toContain("not an email")
  expect((await command("main", ["password", "--email", email, "--stdin"], "short\n")).err).toContain("8 to 128")

  const made = await command("main", ["password", "--email", email, "--stdin"], "first password\n")
  expect(made).toMatchObject({ code: 0, out: `Made the account ${email}.\n` })
  expect((await call(doctarr, "/initialize.json")).json<Initialize>().account).toBe(true)
})

test("signing in works over plain http on a LAN address", async () => {
  expect((await signIn(doctarr, "not the password")).statusCode).toBe(401)

  const response = await signIn(doctarr, "first password")
  expect(response.statusCode).toBe(200)
  expect(cookiesOf(response).length).toBeGreaterThan(0)
  for (const line of cookiesOf(response)) {
    expect(line).toContain("HttpOnly")
    expect(line).not.toContain("Secure")
  }
  cookie = jar(response)

  expect((await call(doctarr, "/initialize.json", { cookie })).json<Initialize>().signedIn).toBe(true)
  expect((await call(doctarr, "/api/v1/overview", { cookie })).statusCode).toBe(200)
  expect((await call(doctarr, "/api/v1/account", { cookie })).json()).toEqual({ email })
  const saved = await call(doctarr, "/api/v1/command", { method: "POST", cookie, origin: `http://${lan}`, body: { name: "RescanFolders" } })
  expect(saved.statusCode).toBe(202)
})

test("behind an https proxy the cookie is marked Secure", async () => {
  const response = await signIn(doctarr, "first password", { host: "doctarr.example.com", origin: "https://doctarr.example.com", https: true })
  expect(response.statusCode).toBe(200)
  for (const line of cookiesOf(response)) expect(line).toContain("Secure")
})

test("a page on another site can't use the signed-in browser", async () => {
  const elsewhere = "http://192.168.1.50:8080"
  expect((await call(doctarr, "/api/v1/overview", { cookie, origin: elsewhere })).statusCode).toBe(401)
  expect((await call(doctarr, "/api/v1/command", { method: "POST", cookie, origin: elsewhere, body: { name: "RescanFolders" } })).statusCode).toBe(401)
  expect((await call(doctarr, "/initialize.json", { cookie, origin: elsewhere })).json<Initialize>().signedIn).toBe(false)
  expect((await signIn(doctarr, "first password", { origin: elsewhere })).statusCode).toBe(403)
})

test("the live socket takes the cookie and turns away a visitor", async () => {
  const address = doctarr.app.server.address() as { port: number }
  const url = `ws://127.0.0.1:${address.port}/ws`
  const hello = (headers?: Record<string, string>) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(url, { headers } as never)
      socket.onmessage = (message) => {
        resolve(String(message.data))
        socket.close()
      }
      socket.onclose = (event) => resolve(`closed ${event.code}`)
    })

  expect(await hello({ cookie })).toContain('"hello"')
  expect(await hello()).toBe("closed 4401")
  expect(await hello({ cookie, origin: "http://elsewhere.example" })).toBe("closed 4401")
})

test("a script still gets in with the API key, and only with the right one", async () => {
  const withKey = await doctarr.app.inject({ url: "/api/v1/system/apikey", headers: { "x-api-key": doctarr.apiKey } })
  expect(withKey.json()).toEqual({ apiKey: doctarr.apiKey })
  expect((await doctarr.app.inject({ url: "/api/v1/overview", headers: { "x-api-key": "wrong" } })).statusCode).toBe(401)
})

test("resetting the password signs every browser out", async () => {
  const reset = await command("main", ["password", "--generate"])
  expect(reset.code).toBe(0)
  expect(reset.out).toContain(`Changed the password for ${email}.`)
  const fresh = /Password: (\S+)/.exec(reset.out)![1]!

  expect((await call(doctarr, "/api/v1/overview", { cookie })).statusCode).toBe(401)
  expect((await signIn(doctarr, "first password")).statusCode).toBe(401)
  expect((await signIn(doctarr, fresh)).statusCode).toBe(200)
})

test("the password can be changed from the dashboard with the current one", async () => {
  await command("main", ["password", "--stdin"], "second password\n")
  const session = jar(await signIn(doctarr, "second password"))
  const change = (currentPassword: string) =>
    call(doctarr, "/api/auth/change-password", {
      method: "POST",
      cookie: session,
      origin: `http://${lan}`,
      body: { currentPassword, newPassword: "third password", revokeOtherSessions: true },
    })

  expect((await change("not it")).statusCode).toBe(400)
  expect((await change("second password")).statusCode).toBe(200)
  expect((await signIn(doctarr, "third password")).statusCode).toBe(200)
})

test("too many wrong passwords from one address are turned away for a while", async () => {
  const from = "10.9.9.9"
  const tries = []
  for (let attempt = 0; attempt < 12; attempt++) tries.push((await signIn(doctarr, "guess number one", { from })).statusCode)
  expect(tries.slice(0, 10)).toEqual(Array(10).fill(401))
  expect(tries.at(-1)).toBe(429)
  // Someone else is not held up by it.
  expect((await signIn(doctarr, "third password", { from: "10.9.9.10" })).statusCode).toBe(200)
})

test("the login works under a URL base", async () => {
  const based = await start("based", { URL_BASE: "/doctarr" })
  await command("based", ["password", "--email", email, "--stdin"], "under a base\n", { URL_BASE: "/doctarr" })

  const response = await signIn(based, "under a base", { from: "10.9.9.11" }, "/doctarr")
  expect(response.statusCode).toBe(200)
  for (const line of cookiesOf(response)) expect(line).toContain("Path=/doctarr;")
  expect((await call(based, "/doctarr/api/v1/overview", { cookie: jar(response) })).statusCode).toBe(200)
  expect((await call(based, "/doctarr/api/v1/overview")).statusCode).toBe(401)
})

test("an install from before the login keeps its API key and asks for a password", async () => {
  const dir = join(home, "upgraded")
  await mkdir(dir, { recursive: true })
  const old = new Database(join(dir, "doctarr.db"))
  old.run(await Bun.file(join(import.meta.dir, "schema-0.1.0.sql")).text())
  old.run("insert into settings (key, value) values ('apiKey', '\"abc\"')")
  old.close()

  const upgraded = await start("upgraded")
  expect(upgraded.apiKey).toBe("abc")
  expect((await call(upgraded, "/initialize.json")).json<Initialize>()).toMatchObject({ login: true, account: false, signedIn: false })
  expect((await upgraded.app.inject({ url: "/api/v1/overview", headers: { "x-api-key": "abc" } })).statusCode).toBe(200)
})

test("with the login turned off the dashboard is open", async () => {
  const open = await start("open", { AUTH: "none" })
  expect((await call(open, "/initialize.json")).json<Initialize>()).toMatchObject({ login: false, account: true, signedIn: true })
  expect((await call(open, "/api/v1/overview")).statusCode).toBe(200)
  // Another site open in the same browser still can't drive it.
  const elsewhere = await call(open, "/api/v1/command", { method: "POST", origin: "http://elsewhere.example", body: { name: "RescanFolders" } })
  expect(elsewhere.statusCode).toBe(401)
  expect((await call(open, "/api/v1/command", { method: "POST", origin: `http://${lan}`, body: { name: "RescanFolders" } })).statusCode).toBe(202)
})
