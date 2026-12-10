import { readdir, stat } from "node:fs/promises"
import { basename, dirname, join, resolve, sep } from "node:path"
import type { FastifyInstance } from "fastify"
import { z, ZodError } from "zod"
import { BadCredentials, type Auth } from "../auth/index.ts"
import type { AutomaticFixes } from "../automatic/index.ts"
import type { Bin } from "../bin/index.ts"
import { ConnectionError } from "../connections/arr.ts"
import type { Connections } from "../connections/index.ts"
import { rootById, roots, setSetting, setting, type Db } from "../db/index.ts"
import type { Bus } from "../events/index.ts"
import { Refused, type Jobs } from "../jobs/index.ts"
import { languages } from "../languages.ts"
import { NotifyError, type Notifications } from "../notify/index.ts"
import { profiles } from "../profiles/index.ts"
import { rules } from "../rules/index.ts"
import type { Scanner } from "../scanner/index.ts"
import type { UntrackedFinder } from "../untracked/index.ts"
import {
  againQuery,
  approveRequest,
  binRequest,
  browseQuery,
  command,
  connectionChanges,
  connectionInput,
  connectionTest,
  fixRequest,
  idParams,
  issueChanges,
  limitQuery,
  notifierChanges,
  notifierInput,
  notifierTest,
  removeRequest,
  rootFolderChanges,
  rootFolderInput,
  ruleParams,
  settingsChanges,
} from "./schemas.ts"
import type { Directory, Hours, Settings, Status } from "./types.ts"
import type { Views } from "./views.ts"

type Deps = {
  db: Db
  bus: Bus
  scanner: Scanner
  jobs: Jobs
  views: Views
  connections: Connections
  untracked: UntrackedFinder
  bin: Bin
  automatic: AutomaticFixes
  notifications: Notifications
  status: Status
  auth: Auth
  apiKey: string
  configDir: string
}

class Invalid extends Error {}

const hidden = new Set(["proc", "sys", "dev", "run", "boot", "etc", "bin", "sbin", "lib", "lib64", "usr", "var", "tmp", "root", "app", "config"])
const isDir = (path: string) => stat(path).then((info) => info.isDirectory(), () => false)
const within = (child: string, parent: string) => child === parent || child.startsWith(parent === sep ? sep : parent + sep)
const title = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export function registerApi(app: FastifyInstance, { db, bus, scanner, jobs, views, connections, untracked, bin, automatic, notifications, status, auth, apiKey, configDir }: Deps) {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof Refused) return reply.code(409).send({ message: error.message })
    if (error instanceof Invalid || error instanceof BadCredentials || error instanceof ConnectionError || error instanceof NotifyError) {
      return reply.code(400).send({ message: error.message })
    }
    if (error instanceof ZodError) return reply.code(400).send({ message: error.issues[0]?.message ?? "That request is not valid" })
    const known = error as { statusCode?: number; message: string }
    if (known.statusCode && known.statusCode < 500) return reply.code(known.statusCode).send({ message: known.message })
    app.log.error(error)
    return reply.code(500).send({ message: "Something went wrong. The log has the details." })
  })

  const id = (request: { params: unknown }) => idParams.parse(request.params).id
  const settings = (): Settings => ({
    recycleDays: setting(db, "recycleDays", 14),
    allowHardlinks: setting(db, "allowHardlinks", false),
    untrackedDays: setting(db, "untrackedDays", 7),
    downloadFolders: setting<string[]>(db, "downloadFolders", []),
    automaticHours: setting<Hours | null>(db, "automaticHours", null),
  })

  app.get("/system/status", () => status)
  app.get("/system/apikey", () => ({ apiKey }))

  app.get("/account", async (_request, reply) => (await auth.account()) ?? reply.code(404).send({ message: "No password has been set yet" }))
  app.put("/account", (request) => auth.setEmail(z.object({ email: z.string() }).parse(request.body).email))

  app.get("/profile", () => profiles.map(({ id, name, summary }) => ({ id, name, summary })))
  app.get("/language", () => languages)
  app.get("/rule", () => rules.map(({ id, name, description }) => ({ id, name, description })))

  app.get("/config", settings)

  app.put("/config", async (request) => {
    const changes = settingsChanges.parse(request.body)
    if (changes.downloadFolders) {
      const folders = [...new Set(changes.downloadFolders.map((folder) => resolve(folder)))]
      for (const folder of folders) {
        if (folder === sep || within(folder, resolve(configDir))) throw new Invalid("That folder can't be a download folder")
        if (!(await isDir(folder))) throw new Invalid(`${folder} does not exist`)
        const root = roots(db).find((candidate) => within(folder, candidate.path) || within(candidate.path, folder))
        if (root) throw new Invalid(`${folder} overlaps the root folder ${root.name}`)
      }
      setSetting(db, "downloadFolders", folders)
      untracked.forget()
    }
    if (changes.recycleDays !== undefined) setSetting(db, "recycleDays", changes.recycleDays)
    if (changes.allowHardlinks !== undefined) {
      setSetting(db, "allowHardlinks", changes.allowHardlinks)
      scanner.reevaluate()
    }
    if (changes.untrackedDays !== undefined) {
      setSetting(db, "untrackedDays", changes.untrackedDays)
      untracked.forget()
    }
    if (changes.automaticHours !== undefined) {
      setSetting(db, "automaticHours", changes.automaticHours)
      bus.emit("automatic.changed", {})
      automatic.poke(0)
    }
    return settings()
  })

  // Folders only, for picking a root folder. Starts where media is usually mounted.
  app.get("/filesystem", async (request): Promise<Directory> => {
    const asked = browseQuery.parse(request.query).path
    let path = asked ? resolve(sep, asked) : sep
    if (!asked) {
      for (const usual of ["/media", "/data", "/mnt"]) {
        const inside = await readdir(usual, { withFileTypes: true }).catch(() => [])
        if (!inside.some((entry) => entry.isDirectory() && !entry.name.startsWith("."))) continue
        path = usual
        break
      }
    }
    const entries = await readdir(path, { withFileTypes: true }).catch(() => {
      throw new Invalid("That folder can't be opened")
    })
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !(path === sep && hidden.has(entry.name)))
      .map((entry) => ({ name: entry.name, path: join(path, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return { path, parent: path === sep ? undefined : dirname(path), directories }
  })

  app.get("/rootfolder", () => Promise.all(roots(db).map(views.rootFolder)))

  app.post("/rootfolder", async (request, reply) => {
    const fields = rootFolderInput.parse(request.body)
    const path = resolve(fields.path)
    if (path === sep || within(path, resolve(configDir))) throw new Invalid("That folder can't be a root folder")
    if (!(await isDir(path))) throw new Invalid("That folder does not exist")
    const clash = roots(db).find((root) => within(path, root.path) || within(root.path, path))
    if (clash) throw new Refused(clash.path === path ? "That folder is already a root folder" : `That folder overlaps the root folder ${clash.name}`)

    const name = fields.name || title(basename(path))
    const { lastInsertRowid } = db.run("insert into root_folders (path, name, kind, profile, mode, language, created_at) values (?, ?, ?, ?, ?, ?, ?)", [
      path,
      name,
      fields.kind,
      fields.profile,
      fields.mode,
      fields.language,
      Date.now(),
    ])
    const root = rootById(db, Number(lastInsertRowid))!
    bus.record("folder", `Added the root folder ${name}`, { rootFolderId: root.id })
    scanner.addRoot(root)
    bus.emit("rootfolder.changed", { id: root.id })
    return reply.code(201).send(await views.rootFolder(root))
  })

  app.put("/rootfolder/:id", async (request) => {
    const root = rootById(db, id(request))
    if (!root) throw new Refused("That root folder is no longer there")
    const fields = { ...root, ...rootFolderChanges.parse(request.body) }
    const name = fields.name || root.name
    db.run("update root_folders set name = ?, kind = ?, profile = ?, mode = ?, language = ? where id = ?", [
      name,
      fields.kind,
      fields.profile,
      fields.mode,
      fields.language,
      root.id,
    ])
    if (fields.profile !== root.profile || fields.language !== root.language) scanner.reevaluate(root.id)
    bus.emit("rootfolder.changed", { id: root.id })
    return views.rootFolder(rootById(db, root.id)!)
  })

  app.delete("/rootfolder/:id", (request, reply) => {
    const root = rootById(db, id(request))
    if (!root) return reply.code(204).send()
    const active = db.query<{ id: number; status: string }, [number]>("select id, status from jobs where root_id = ? and status in ('queued', 'running')").all(root.id)
    if (active.some((job) => job.status === "running")) throw new Refused("A fix is running in this root folder. Wait for it to finish or cancel it first.")
    for (const job of active) jobs.cancel(job.id)
    scanner.removeRoot(root.id)
    db.run("delete from root_folders where id = ?", [root.id])
    bus.record("folder", `Removed the root folder ${root.name}. Its files were not touched.`)
    bus.emit("rootfolder.changed", { id: root.id })
    return reply.code(204).send()
  })

  app.get("/connection", () => connections.list())
  // Tries an address and key without saving them.
  app.post("/connection/test", (request) => connections.test(connectionTest.parse(request.body)))
  app.get("/connection/:id/check", (request) => connections.check(id(request), againQuery.parse(request.query).again))

  app.post("/connection", async (request, reply) => {
    const saved = await connections.add(connectionInput.parse(request.body))
    bus.record("folder", `Connected ${saved.name}`)
    untracked.forget()
    bus.emit("connection.changed", { id: saved.id })
    return reply.code(201).send(saved)
  })

  app.put("/connection/:id", async (request) => {
    const saved = await connections.change(id(request), connectionChanges.parse(request.body))
    untracked.forget()
    bus.emit("connection.changed", { id: saved.id })
    return saved
  })

  app.delete("/connection/:id", (request, reply) => {
    connections.remove(id(request))
    untracked.forget()
    bus.emit("connection.changed", { id: id(request) })
    return reply.code(204).send()
  })

  // How each rule stands in the folders that fix automatically, and the fixes that wait for an OK.
  app.get("/automatic", () => automatic.status())
  const rule = (request: { params: unknown }) => ruleParams.parse(request.params).rule
  app.post("/automatic/:rule/approve", (request) => automatic.approve(rule(request), approveRequest.parse(request.body ?? {}).ids))
  app.post("/automatic/:rule/resume", (request, reply) => {
    automatic.resume(rule(request))
    return reply.code(204).send()
  })
  app.post("/automatic/:rule/reset", (request, reply) => {
    automatic.reset(rule(request))
    return reply.code(204).send()
  })

  // Where word of new problems and finished fixes is sent. Passwords and tokens are saved and never sent back.
  app.get("/notifier", () => notifications.list())
  // Sends one test message, to a saved notifier or to details not saved yet.
  app.post("/notifier/test", async (request) => {
    await notifications.test(notifierTest.parse(request.body))
    return { sent: true }
  })
  app.post("/notifier", (request, reply) => {
    const saved = notifications.add(notifierInput.parse(request.body))
    bus.emit("notifier.changed", { id: saved.id })
    return reply.code(201).send(saved)
  })
  app.put("/notifier/:id", (request) => {
    const saved = notifications.change(id(request), notifierChanges.parse(request.body))
    bus.emit("notifier.changed", { id: saved.id })
    return saved
  })
  app.delete("/notifier/:id", (request, reply) => {
    notifications.remove(id(request))
    bus.emit("notifier.changed", { id: id(request) })
    return reply.code(204).send()
  })

  // What is in the folders the connected apps keep that none of them track. Reading it changes nothing.
  app.get("/untracked", (request) => untracked.list(againQuery.parse(request.query).again))

  // Moves untracked things into their library folder's Recycling Bin. Each one is checked again first.
  app.post("/untracked/remove", (request) => bin.remove(removeRequest.parse(request.body)))

  app.get("/recyclebin", () => bin.list())
  app.post("/recyclebin/restore", (request) => bin.act("restore", binRequest.parse(request.body).items))
  // Deletes for good. There is no undo after this.
  app.post("/recyclebin/delete", (request) => bin.act("delete", binRequest.parse(request.body).items))

  app.get("/overview", () => views.overview())
  app.get("/activity", (request) => views.activity(limitQuery(20, 200).parse(request.query).limit))

  app.get("/issue", () => views.issues())

  app.get("/issue/:id", (request, reply) => views.issueDetail(id(request)) ?? reply.code(404).send({ message: "That issue is no longer there" }))

  app.put("/issue/:id", (request, reply) => {
    const { status } = issueChanges.parse(request.body)
    const issue = db
      .query<{ id: number; root_id: number }, [number]>("select i.id, f.root_id from issues i join files f on f.id = i.file_id where i.id = ?")
      .get(id(request))
    if (!issue) return reply.code(404).send({ message: "That issue is no longer there" })
    db.run("update issues set status = ? where id = ?", [status, issue.id])
    bus.emit("issue.changed", { id: issue.id, rootFolderId: issue.root_id })
    return views.issueDetail(issue.id)
  })

  app.post("/issue/fix", (request) => {
    const body = fixRequest.parse(request.body)
    return "all" in body ? jobs.fixAll() : jobs.fixMany(body.ids)
  })

  app.get("/queue", () => views.queue())
  app.get("/history", (request) => views.history(limitQuery(50, 500).parse(request.query).limit))
  app.get("/job/:id", (request, reply) => views.jobDetail(id(request)) ?? reply.code(404).send({ message: "That fix is no longer there" }))

  app.delete("/job/:id", (request, reply) => {
    jobs.cancel(id(request))
    return reply.code(204).send()
  })

  app.post("/job/:id/restore", async (request) => {
    await jobs.restore(id(request))
    return views.jobDetail(id(request))
  })

  app.post("/job/:id/confirm", async (request) => {
    await jobs.confirm(id(request))
    return views.jobDetail(id(request))
  })

  app.post("/command", (request, reply) => {
    const body = command.parse(request.body)
    if (body.rootFolderId === undefined) scanner.scanAll()
    else if (rootById(db, body.rootFolderId)) scanner.scan(body.rootFolderId)
    else throw new Refused("That root folder is no longer there")
    return reply.code(202).send({ name: body.name })
  })
}
