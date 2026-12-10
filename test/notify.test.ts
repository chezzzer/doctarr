import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import type { Notifier } from "../server/src/api/types.ts"
import { createApp, type App } from "../server/src/app.ts"
import { loadConfig } from "../server/src/config.ts"
import { openDb } from "../server/src/db/index.ts"
import { createBus } from "../server/src/events/index.ts"
import { createNotifications, type Message } from "../server/src/notify/index.ts"
import { scrub, services } from "../server/src/notify/services.ts"
import { cleanup, scratch } from "./fixtures.ts"

const home = join(scratch, `notify-${crypto.randomUUID().slice(0, 8)}`)

type Hit = { path: string; type: string | null; auth: string | null; body: string }

// Somewhere for a webhook or an ntfy message to land.
function catcher() {
  const hits: Hit[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      hits.push({ path: url.pathname + url.search, type: request.headers.get("content-type"), auth: request.headers.get("authorization"), body: await request.text() })
      // ntfy answers with the message it took, and its sender reads that. A plain webhook's answer is not read.
      return Response.json({ id: "caught", time: 1, event: "message", topic: url.pathname.slice(1) })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, hits, stop: () => server.stop(true) }
}

type Mail = { from: string; to: string[]; login?: string; data: string }

// A mail server that takes whatever it is given and keeps it. It speaks just enough SMTP for one message at a time.
function mailCatcher() {
  const mails: Mail[] = []
  const server = Bun.listen<{ buffer: string; reading: boolean; mail: Mail }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { buffer: "", reading: false, mail: { from: "", to: [], data: "" } }
        socket.write("220 catcher ESMTP\r\n")
      },
      data(socket, chunk) {
        const state = socket.data
        state.buffer += chunk.toString()
        for (;;) {
          if (state.reading) {
            const end = state.buffer.indexOf("\r\n.\r\n")
            if (end === -1) return
            mails.push({ ...state.mail, data: state.buffer.slice(0, end) })
            state.buffer = state.buffer.slice(end + 5)
            state.reading = false
            socket.write("250 OK\r\n")
            continue
          }
          const end = state.buffer.indexOf("\r\n")
          if (end === -1) return
          const line = state.buffer.slice(0, end)
          state.buffer = state.buffer.slice(end + 2)
          const word = line.toUpperCase()
          if (word.startsWith("EHLO")) socket.write("250-catcher\r\n250 AUTH PLAIN\r\n")
          else if (word.startsWith("AUTH PLAIN")) {
            state.mail.login = Buffer.from(line.slice(11), "base64").toString().split("\0").slice(1).join(" / ")
            socket.write("235 OK\r\n")
          } else if (word.startsWith("MAIL FROM:")) {
            state.mail.from = line.slice(10).trim()
            socket.write("250 OK\r\n")
          } else if (word.startsWith("RCPT TO:")) {
            state.mail.to.push(line.slice(8).trim())
            socket.write("250 OK\r\n")
          } else if (word === "DATA") {
            state.reading = true
            socket.write("354 Go ahead\r\n")
          } else if (word === "QUIT") {
            socket.write("221 Bye\r\n")
            socket.end()
          } else socket.write("250 OK\r\n")
        }
      },
    },
  })
  return { port: server.port, mails, stop: () => server.stop(true) }
}

beforeAll(() => mkdir(home, { recursive: true }))
afterAll(() => cleanup(home))

test("each kind of notification becomes the right address, and its secrets can be taken out of any text", () => {
  const mail = services.email.url(
    services.email.schema.parse({ host: "mail.example.com", port: "587", username: "me@example.com", password: "p@ss w:rd/1", from: "doctarr@example.com", to: "a@example.com, b@example.com" }),
  )
  expect(mail).toStartWith("smtp://me%40example.com:p%40ss%20w%3Ard%2F1@mail.example.com:587/?")
  expect(new URL(mail).searchParams.get("to")).toBe("a@example.com,b@example.com")
  expect(new URL(mail).searchParams.get("encryption")).toBe("Auto")
  const open = services.email.url(services.email.schema.parse({ host: "10.0.0.5", port: "25", encryption: "none", from: "doctarr@example.com", to: "a@example.com" }))
  expect(open).toStartWith("smtp://10.0.0.5:25/?")
  expect(open).toContain("auth=None")
  expect(open).toContain("usestarttls=No")

  expect(services.discord.url({ webhook: "https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-123" })).toBe("discord://abcDEF_ghi-123@123456789012345678?splitlines=No")
  expect(services.discord.schema.safeParse({ webhook: "https://example.com/api/webhooks/1/abc" }).success).toBe(false)
  expect(services.ntfy.url(services.ntfy.schema.parse({ topic: "doctarr-home" }))).toBe("ntfy://ntfy.sh/doctarr-home")
  expect(services.ntfy.url({ server: "http://ntfy.lan:8080", topic: "media", token: "tk_secret123" })).toBe("ntfy://ntfy.lan:8080/media?disabletls=Yes&token=tk_secret123")
  expect(services.webhook.url({ url: "https://example.com/hook/abc?key=1" })).toBe("generic+https://example.com/hook/abc?key=1&template=json")
  expect(services.email.schema.safeParse({ host: "mail.example.com", port: "587", from: "doctarr@example.com", to: "not an address" }).success).toBe(false)

  expect(scrub(`dial tcp: lookup failed for smtp://me%40example.com:p%40ss%20w%3Ard%2F1@mail.example.com (password "p@ss w:rd/1")`, mail)).not.toMatch(/p@ss|p%40ss/)
  expect(scrub("401 from https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-123", "discord://abcDEF_ghi-123@123456789012345678")).not.toContain("abcDEF_ghi-123")
})

test("what happened is sent as one message, with only what each notifier asked for", async () => {
  const hook = catcher()
  const db = openDb(join(home, "digest.db"))
  const bus = createBus(db)
  const notifications = createNotifications({ db, bus, scanner: { scanning: () => undefined }, log: console as never, quietMs: 60_000 })
  try {
    notifications.add({ service: "webhook", fields: { url: `${hook.url}/everything?key=sekrit-key-1` }, events: ["problems", "fixed", "failed", "warnings"] })
    notifications.add({ name: "Failures", service: "webhook", fields: { url: `${hook.url}/failures` }, events: ["failed"] })
    notifications.add({ name: "Off", service: "webhook", fields: { url: `${hook.url}/off` }, events: ["fixed"], enabled: false })

    db.run("insert into root_folders (id, path, name, kind, profile, mode, language, created_at) values (1, '/media/movies', 'Movies', 'movies', 'generic', 'report', 'eng', 1)")
    // More than one query takes as values, as a first scan of a big library would find.
    const many = 1200
    db.transaction(() => {
      for (let file = 1; file <= many; file++) {
        db.run("insert into files (id, root_id, path, size, mtime, scanned_at) values (?, 1, ?, 1, 1, 1)", [file, `/media/movies/Film ${file}/Film ${file}.mkv`])
        db.run("insert into issues (id, file_id, rule, severity, title, detail, data, fixable, created_at) values (?, ?, 'audio-first-track-incompatible', 'error', ?, '', '{}', 1, 1)", [
          file,
          file,
          "Your TV can't play this file's first audio track",
        ])
      }
    })()
    for (let file = 1; file <= many; file++) bus.emit("issue.created", { id: file, rootFolderId: 1, rule: "audio-first-track-incompatible", path: `/media/movies/Film ${file}/Film ${file}.mkv` })
    // One of them was dealt with before the message went out.
    db.run("delete from issues where id = 13")
    bus.record("fixed", "Fixed Quiet Machines (2022).mkv")
    bus.record("failed", "Couldn't fix Winter Signal (2020).mkv. The new file didn't pass its checks.")
    bus.record("scan", `Checked Movies, ${many} files, ${many} issues`)
    expect(hook.hits).toEqual([])

    await notifications.flush()
    expect(hook.hits.map((hit) => hit.path).sort()).toEqual(["/everything?key=sekrit-key-1", "/failures"])
    const [all, failures] = hook.hits.sort((a, b) => a.path.localeCompare(b.path)).map((hit) => JSON.parse(hit.body) as { title: string; message: string })
    expect(all!.title).toBe("Doctarr: 1 fix failed, 1 file fixed, 1,199 new problems")
    expect(all!.message).toBe(
      [
        "Failed",
        "  Couldn't fix Winter Signal (2020).mkv. The new file didn't pass its checks.",
        "",
        "Fixed",
        "  Quiet Machines (2022).mkv",
        "Each original is kept for 14 days.",
        "",
        "New problems",
        "In Movies",
        ...[1, 10, 100, 1000, 1001, 1002, 1003, 1004, 1005, 1006].map((file) => `  Film ${file}.mkv: Your TV can't play this file's first audio track`),
        "  and 1,189 more",
      ].join("\n"),
    )
    expect(failures).toEqual({ title: "Doctarr: 1 fix failed", message: "Failed\n  Couldn't fix Winter Signal (2020).mkv. The new file didn't pass its checks." })

    // Nothing new, nothing sent.
    await notifications.flush()
    expect(hook.hits).toHaveLength(2)
    const [first] = notifications.list().filter((notifier) => notifier.name === "Webhook")
    expect(first!.lastAt).toBeGreaterThan(0)
    expect(first!.lastError).toBeUndefined()
  } finally {
    await notifications.stop()
    hook.stop()
    db.close()
  }
})

test("a message goes out by itself once things have been quiet, and waits while a scan is running", async () => {
  const hook = catcher()
  const db = openDb(join(home, "quiet.db"))
  const bus = createBus(db)
  let scanning = true
  db.run("insert into root_folders (id, path, name, kind, profile, mode, language, created_at) values (1, '/media/movies', 'Movies', 'movies', 'generic', 'report', 'eng', 1)")
  const notifications = createNotifications({ db, bus, scanner: { scanning: () => (scanning ? ({ done: 1, total: 2 } as never) : undefined) }, log: console as never, quietMs: 80 })
  try {
    notifications.add({ service: "webhook", fields: { url: hook.url }, events: ["warnings"] })
    bus.record("warning", "Movies looks empty, so nothing was changed. Is the drive mounted?")
    await Bun.sleep(300)
    expect(hook.hits).toEqual([])
    scanning = false
    await Bun.sleep(400)
    await notifications.idle()
    expect(hook.hits.map((hit) => (JSON.parse(hit.body) as Message & { message: string }).message)).toEqual(["Needs a look\n  Movies looks empty, so nothing was changed. Is the drive mounted?"])
  } finally {
    await notifications.stop()
    hook.stop()
    db.close()
  }
})

test("email goes to a mail server with the sign-in it was given, and ntfy to its topic", async () => {
  const mail = mailCatcher()
  const hook = catcher()
  const db = openDb(join(home, "mail.db"))
  const bus = createBus(db)
  const notifications = createNotifications({ db, bus, scanner: { scanning: () => undefined }, log: console as never })
  try {
    const fields = { host: "127.0.0.1", port: String(mail.port), encryption: "none", username: "me@example.com", password: "p@ss w:rd/1", from: "doctarr@example.com", to: "ryan@example.com, other@example.com" }
    await notifications.test({ service: "email", fields })
    // One mail for each recipient.
    expect(mail.mails).toHaveLength(2)
    expect(mail.mails.map((sent) => sent.to.join(" ")).sort()).toEqual([expect.stringContaining("other@example.com"), expect.stringContaining("ryan@example.com")])
    for (const sent of mail.mails) {
      expect(sent).toMatchObject({ from: expect.stringContaining("doctarr@example.com"), login: "me@example.com / p@ss w:rd/1" })
      expect(sent.data).toContain("Subject: Doctarr: test")
      expect(sent.data).toContain("This is a test from Doctarr")
    }

    await notifications.test({ service: "ntfy", fields: { server: hook.url, topic: "doctarr-test", token: "tk_secret123" } })
    expect(hook.hits).toHaveLength(1)
    expect(hook.hits[0]!.auth).toBe("Bearer tk_secret123")
    expect(hook.hits[0]!.path + hook.hits[0]!.body).toContain("doctarr-test")
    expect(hook.hits[0]!.body).toContain("This is a test from Doctarr")
  } finally {
    await notifications.stop()
    mail.stop()
    hook.stop()
    db.close()
  }
})

test("through the API a secret is saved, kept and never sent back, and a failed send says why without it", async () => {
  const hook = catcher()
  const config = loadConfig({ CONFIG_DIR: join(home, "config"), PORT: "0", WEB_DIR: join(home, "no-web") })
  const doctarr: App = await createApp({ ...config, log: false, watch: false })
  const api = async <T>(path: string, method = "GET", body?: unknown) => {
    const response = await doctarr.app.inject({
      method: method as "GET",
      url: `/api/v1${path}`,
      headers: { "x-api-key": doctarr.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.statusCode, body: (response.body ? response.json() : undefined) as T, text: response.body }
  }
  try {
    const dead = "http://127.0.0.1:9/hook/sekrit-path-token?key=sekrit-query-key"
    const refused = await api<{ message: string }>("/notifier/test", "POST", { service: "webhook", fields: { url: dead } })
    expect(refused.status).toBe(400)
    expect(refused.body.message).toBe("Nothing answered at that address. Check the address and the port.")
    const unknown = await api<{ message: string }>("/notifier/test", "POST", { service: "other", fields: { url: "nonsense://sekrit-token@somewhere" } })
    expect(unknown.body.message).toBe("Shoutrrr doesn't know that kind of address.")
    expect(unknown.text).not.toContain("sekrit")
    expect(refused.text).not.toContain("sekrit")
    expect((await api<{ message: string }>("/notifier", "POST", { service: "discord", fields: { webhook: "https://example.com/nope" }, events: ["fixed"] })).body.message).toContain("isn't a Discord webhook address")
    expect((await api("/notifier", "POST", { service: "webhook", fields: { url: hook.url }, events: [] })).status).toBe(400)

    const made = await api<Notifier>("/notifier", "POST", { service: "email", fields: { host: "mail.example.com", port: "587", username: "me", password: "hunter2-secret", from: "d@example.com", to: "r@example.com" }, events: ["problems", "failed"] })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ name: "Email", service: "email", enabled: true, secrets: ["password"], fields: { host: "mail.example.com", username: "me" } })
    expect(made.text).not.toContain("hunter2")
    expect((await api("/notifier")).text).not.toContain("hunter2")

    // Changing the recipient with the password left empty keeps the saved password.
    const changed = await api<Notifier>(`/notifier/${made.body.id}`, "PUT", { fields: { ...made.body.fields, to: "new@example.com", password: "" }, name: "Mail to me" })
    expect(changed.body).toMatchObject({ name: "Mail to me", secrets: ["password"], fields: { to: "new@example.com" } })
    const saved = doctarr.db.query<{ fields: string }, [number]>("select fields from notifiers where id = ?").get(made.body.id)!
    expect(JSON.parse(saved.fields)).toMatchObject({ password: "hunter2-secret", to: "new@example.com" })

    // A saved one is tested by its id, and the result is kept on it.
    const working = await api<Notifier>("/notifier", "POST", { name: "Hook", service: "webhook", fields: { url: `${hook.url}/in` }, events: ["fixed"] })
    expect(working.body).toMatchObject({ fields: {}, secrets: ["url"] })
    expect((await api<{ sent: boolean }>("/notifier/test", "POST", { id: working.body.id })).body).toEqual({ sent: true })
    expect(JSON.parse(hook.hits[0]!.body)).toEqual({ title: "Doctarr: test", message: "This is a test from Doctarr. Notifications are working." })
    expect((await api<Notifier[]>("/notifier")).body.find((notifier) => notifier.id === working.body.id)!.lastAt).toBeGreaterThan(0)

    expect((await api(`/notifier/${working.body.id}`, "DELETE")).status).toBe(204)
    expect((await api<Notifier[]>("/notifier")).body.map((notifier) => notifier.name)).toEqual(["Mail to me"])
  } finally {
    hook.stop()
    await doctarr.stop()
  }
})
