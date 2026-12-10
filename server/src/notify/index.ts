import { basename } from "node:path"
import type { FastifyBaseLogger } from "fastify"
import type { Notifier, NotifierInput, NotifierService, NotifyEvent, ServerEvent } from "../api/types.ts"
import { roots, setting, type Db } from "../db/index.ts"
import type { Bus } from "../events/index.ts"
import type { Scanner } from "../scanner/index.ts"
import { scrub, services } from "./services.ts"

export class NotifyError extends Error {}

type Row = {
  id: number
  name: string
  service: NotifierService
  fields: string
  events: string
  enabled: number
  last_at: number | null
  last_error: string | null
}

export type Message = { title: string; body: string }
type Send = (url: string, message: Message) => Promise<void>

const names: Record<NotifierService, string> = { email: "Email", discord: "Discord", ntfy: "ntfy", webhook: "Webhook", other: "Shoutrrr" }

// The usual ways a send fails, said plainly. Anything else is shown as shoutrrr said it.
const known: [RegExp, string][] = [
  [/no such host|server misbehaving/i, "That server wasn't found. Check the address."],
  [/connection refused/i, "Nothing answered at that address. Check the address and the port."],
  [/i\/o timeout|deadline exceeded|timed out/i, "It took too long to answer."],
  [/x509|certificate/i, "The server's certificate wasn't accepted."],
  [/\b535\b|authentication failed|not accepted|invalid credentials/i, "The mail server refused the username or password."],
  [/first record does not look like a TLS handshake|tls: /i, "The server didn't answer with the encryption that was chosen. Try another setting."],
  [/unknown service/i, "Shoutrrr doesn't know that kind of address."],
  [/\b401\b|\b403\b|unauthorized|forbidden/i, "It was refused. Check the token or the address."],
  [/\b404\b/i, "Nothing was found at that address."],
]

function plain(said: string) {
  const usual = known.find(([pattern]) => pattern.test(said))?.[1]
  if (usual) return usual
  const status = /status code:? (\d{3}[\w ]*)/i.exec(said)?.[1]
  return status ? `The server answered ${status.trim()}.` : said
}

// Hands a message to the shoutrrr program. The address goes in through the environment and the text through stdin,
// so a password in the address is never on a command line that other processes can read.
export const shoutrrr: Send = async (url, { title, body }) => {
  let proc
  try {
    proc = Bun.spawn(["shoutrrr", "send", "--title", title, "--message", "-"], {
      env: { PATH: process.env.PATH ?? "", SHOUTRRR_URL: url },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    })
  } catch {
    throw new NotifyError("The shoutrrr program that sends notifications isn't installed here")
  }
  proc.stdin.write(body)
  proc.stdin.end()
  const timer = setTimeout(() => proc.kill("SIGKILL"), 30_000)
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  clearTimeout(timer)
  if (code === 0) return
  const lines = `${stdout}\n${stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  const said = lines.find((line) => !/^(Reading from STDIN|Read \d+ byte)/.test(line)) ?? (code === null || code > 128 ? "It took too long to answer" : `It failed with code ${code}`)
  throw new NotifyError(plain(scrub(said, url)))
}

type Pending = { issues: Set<number>; fixed: string[]; failed: string[]; warnings: string[]; since: number }
const nothing = (): Pending => ({ issues: new Set(), fixed: [], failed: [], warnings: [], since: 0 })
const shown = 10
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`

function listed(lines: string[]) {
  const first = lines.slice(0, shown).map((line) => `  ${line}`)
  return lines.length > shown ? [...first, `  and ${(lines.length - shown).toLocaleString("en")} more`] : first
}

type Deps = {
  db: Db
  bus: Bus
  scanner: Pick<Scanner, "scanning">
  log: FastifyBaseLogger
  send?: Send
  // A message goes out once nothing new has happened for this long, so a scan or a run of fixes is one message.
  quietMs?: number
  // While a scan or a fix is still going the message waits, but never longer than this.
  maxWaitMs?: number
}

export function createNotifications({ db, bus, scanner, log, send = shoutrrr, quietMs = 60_000, maxWaitMs = 30 * 60_000 }: Deps) {
  let pending = nothing()
  let timer: ReturnType<typeof setTimeout> | undefined
  let sending: Promise<void> = Promise.resolve()

  const rows = () => db.query<Row, []>("select * from notifiers order by name, id").all()
  const row = (id: number) => db.query<Row, [number]>("select * from notifiers where id = ?").get(id) ?? undefined

  function view(found: Row): Notifier {
    const fields = JSON.parse(found.fields) as Record<string, string>
    const { secrets } = services[found.service]
    return {
      id: found.id,
      name: found.name,
      service: found.service,
      enabled: found.enabled === 1,
      events: JSON.parse(found.events) as NotifyEvent[],
      fields: Object.fromEntries(Object.entries(fields).filter(([name]) => !secrets.includes(name))),
      secrets: secrets.filter((name) => !!fields[name]),
      lastAt: found.last_at ?? undefined,
      lastError: found.last_error ?? undefined,
    }
  }

  // The fields as they should be saved: checked, with a secret that was left empty taken from what is already saved.
  function settle(service: NotifierService, given: Record<string, string>, saved?: Row) {
    const known = services[service]
    if (!known) throw new NotifyError("Doctarr doesn't know that kind of notification")
    const kept = saved && saved.service === service ? (JSON.parse(saved.fields) as Record<string, string>) : {}
    const merged = { ...given }
    for (const name of known.secrets) if (!merged[name]?.trim() && kept[name]) merged[name] = kept[name]
    const parsed = known.schema.safeParse(merged)
    if (!parsed.success) throw new NotifyError(parsed.error.issues[0]?.message ?? "Check what you entered")
    return parsed.data
  }

  const busy = () =>
    roots(db).some((root) => scanner.scanning(root.id)) || !!db.query<{ id: number }, []>("select id from jobs where status in ('queued', 'running') limit 1").get()

  // What happened since the last message, as the sections one notifier asked for.
  function compose(batch: Pending, events: NotifyEvent[]): Message | undefined {
    const headline: string[] = []
    const body: string[] = []
    const section = (title: string, lines: string[], after?: string) => body.push([title, ...lines, ...(after ? [after] : [])].join("\n"))

    if (events.includes("failed") && batch.failed.length) {
      headline.push(count(batch.failed.length, "fix failed", "fixes failed"))
      section("Failed", listed(batch.failed))
    }
    if (events.includes("warnings") && batch.warnings.length) {
      headline.push(count(batch.warnings.length, "warning"))
      section("Needs a look", listed(batch.warnings))
    }
    if (events.includes("fixed") && batch.fixed.length) {
      headline.push(`${count(batch.fixed.length, "file")} fixed`)
      section("Fixed", listed(batch.fixed), `Each original is kept for ${count(setting(db, "recycleDays", 14), "day")}.`)
    }
    if (events.includes("problems") && batch.issues.size) {
      // A first scan of a big library can find tens of thousands, more than one query takes as values.
      const ids = [...batch.issues]
      const found: { title: string; path: string; folder: string }[] = []
      for (let from = 0; from < ids.length; from += 500) {
        const some = ids.slice(from, from + 500)
        found.push(
          ...db
            .query<{ title: string; path: string; folder: string }, number[]>(
              `select i.title, f.path, r.name as folder from issues i join files f on f.id = i.file_id join root_folders r on r.id = f.root_id
               where i.id in (${some.map(() => "?").join(", ")})`,
            )
            .all(...some),
        )
      }
      found.sort((a, b) => a.folder.localeCompare(b.folder) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      if (found.length) {
        headline.push(count(found.length, "new problem"))
        const folders = [...new Set(found.map((issue) => issue.folder))]
        const lines = folders.flatMap((folder) => {
          const inside = found.filter((issue) => issue.folder === folder)
          return [`In ${folder}`, ...listed(inside.map((issue) => `${basename(issue.path)}: ${issue.title}`))]
        })
        section("New problems", lines)
      }
    }
    return headline.length ? { title: `Doctarr: ${headline.join(", ")}`, body: body.join("\n\n") } : undefined
  }

  async function deliver(found: Row, message: Message) {
    const fields = JSON.parse(found.fields) as Record<string, string>
    let error: string | undefined
    try {
      await send(services[found.service].url(fields), message)
    } catch (caught) {
      // A failed send is written here and to the log, never to the activity list: that would send another message.
      error = caught instanceof NotifyError ? caught.message : "It couldn't be sent"
      log.warn(`The notification to ${found.name} wasn't sent. ${error}`)
    }
    db.run("update notifiers set last_at = ?, last_error = ? where id = ?", [Date.now(), error ?? null, found.id])
    bus.emit("notifier.changed", { id: found.id })
  }

  function flush() {
    clearTimeout(timer)
    timer = undefined
    const batch = pending
    pending = nothing()
    // One message that can't be put together must not stop the ones after it.
    sending = sending
      .then(async () => {
        for (const found of rows()) {
          if (!found.enabled) continue
          const message = compose(batch, JSON.parse(found.events) as NotifyEvent[])
          if (message) await deliver(found, message)
        }
      })
      .catch((error) => log.error(error))
    return sending
  }

  function arm() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      // A scan or a run of fixes that is still going will have more to say.
      if (busy() && Date.now() - pending.since < maxWaitMs) arm()
      else void flush()
    }, quietMs)
    timer.unref?.()
  }

  function note(add: (batch: Pending) => void) {
    add(pending)
    pending.since ||= Date.now()
    arm()
  }

  const stopListening = bus.subscribe((event: ServerEvent) => {
    if (event.type === "issue.created") note((batch) => batch.issues.add(event.data.id))
    if (event.type !== "activity") return
    const { kind, message } = event.data
    if (kind === "fixed") note((batch) => batch.fixed.push(message.replace(/^Fixed /, "")))
    if (kind === "failed") note((batch) => batch.failed.push(message))
    if (kind === "warning") note((batch) => batch.warnings.push(message))
  })

  return {
    list: () => rows().map(view),

    add(input: NotifierInput) {
      const fields = settle(input.service, input.fields)
      const name = input.name?.trim() || names[input.service]
      const { lastInsertRowid } = db.run("insert into notifiers (name, service, fields, events, enabled, created_at) values (?, ?, ?, ?, ?, ?)", [
        name,
        input.service,
        JSON.stringify(fields),
        JSON.stringify(input.events),
        input.enabled === false ? 0 : 1,
        Date.now(),
      ])
      return view(row(Number(lastInsertRowid))!)
    },

    change(id: number, input: Partial<NotifierInput>) {
      const saved = row(id)
      if (!saved) throw new NotifyError("That notification is gone")
      const service = input.service ?? saved.service
      if (service !== saved.service && !input.fields) throw new NotifyError("Enter the details for the new kind of notification")
      const fields = input.fields ? settle(service, input.fields, saved) : (JSON.parse(saved.fields) as Record<string, string>)
      db.run("update notifiers set name = ?, service = ?, fields = ?, events = ?, enabled = ?, last_error = null where id = ?", [
        input.name?.trim() || saved.name,
        service,
        JSON.stringify(fields),
        JSON.stringify(input.events ?? JSON.parse(saved.events)),
        input.enabled === undefined ? saved.enabled : input.enabled ? 1 : 0,
        id,
      ])
      return view(row(id)!)
    },

    remove(id: number) {
      db.run("delete from notifiers where id = ?", [id])
    },

    // Sends one message now, to a saved notifier or to details that haven't been saved yet. The error is the answer's.
    async test({ id, service, fields }: { id?: number; service?: NotifierService; fields?: Record<string, string> }) {
      const saved = id === undefined ? undefined : row(id)
      if (id !== undefined && !saved) throw new NotifyError("That notification is gone")
      const kind = service ?? saved?.service
      if (!kind) throw new NotifyError("Choose where the notification goes")
      const settled = fields ? settle(kind, fields, saved) : (JSON.parse(saved!.fields) as Record<string, string>)
      await send(services[kind].url(settled), { title: "Doctarr: test", body: "This is a test from Doctarr. Notifications are working." })
      if (saved) {
        db.run("update notifiers set last_at = ?, last_error = null where id = ?", [Date.now(), saved.id])
        bus.emit("notifier.changed", { id: saved.id })
      }
    },

    // Sends whatever is waiting now. Resolves when every message has gone or failed.
    flush,
    idle: () => sending,
    stop() {
      clearTimeout(timer)
      stopListening()
      return sending
    },
  }
}

export type Notifications = ReturnType<typeof createNotifications>
