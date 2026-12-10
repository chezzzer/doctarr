import { z } from "zod"
import type { NotifierService } from "../api/types.ts"

// Each place a notification can go: what is asked for, which of it is secret, and the Shoutrrr address it becomes.
// A secret is stored but never sent back to the browser.
type Service = { schema: z.ZodType<Record<string, string>>; secrets: string[]; url: (fields: Record<string, string>) => string }

const text = (message: string) => z.string().trim().min(1, message)
const optional = z.string().trim().default("")
const address = (message: string) => text(message).refine((value) => /^https?:\/\/[^\s/]+/i.test(value), message)

const encryption = { auto: "Auto", starttls: "ExplicitTLS", tls: "ImplicitTLS", none: "None" }

const email: Service = {
  schema: z.object({
    host: text("Enter the mail server"),
    port: text("Enter the port").regex(/^\d{1,5}$/, "The port is a number"),
    encryption: z.enum(["auto", "starttls", "tls", "none"]).default("auto"),
    username: optional,
    password: optional,
    from: text("Enter the address the mail comes from").regex(/^[^\s@]+@[^\s@]+$/, "The from address doesn't look like an email address"),
    to: text("Enter who the mail goes to").refine((value) => value.split(",").every((one) => /^[^\s@]+@[^\s@]+$/.test(one.trim())), "Each recipient has to be an email address"),
  }),
  secrets: ["password"],
  url(fields) {
    const login = fields.username ? `${encodeURIComponent(fields.username)}:${encodeURIComponent(fields.password ?? "")}@` : ""
    const query = new URLSearchParams({
      from: fields.from!,
      to: fields
        .to!.split(",")
        .map((one) => one.trim())
        .join(","),
      fromname: "Doctarr",
      encryption: encryption[fields.encryption as keyof typeof encryption],
      // Without a name there is nothing to sign in with, and some servers refuse the attempt.
      auth: fields.username ? "Unknown" : "None",
      usestarttls: fields.encryption === "none" || fields.encryption === "tls" ? "No" : "Yes",
    })
    return `smtp://${login}${fields.host}:${fields.port}/?${query}`
  },
}

// The address Discord gives for a channel's webhook: https://discord.com/api/webhooks/<id>/<token>
const discordHook = /^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\/(\d+)\/([\w-]+)\/?(?:\?.*)?$/i

const discord: Service = {
  schema: z.object({ webhook: text("Paste the webhook address").regex(discordHook, "That isn't a Discord webhook address. It starts with https://discord.com/api/webhooks/") }),
  secrets: ["webhook"],
  url(fields) {
    const [, id, token] = discordHook.exec(fields.webhook!)!
    // One message, not one for each line.
    return `discord://${token}@${id}?splitlines=No`
  },
}

const ntfy: Service = {
  schema: z.object({
    server: address("Enter the server's address, starting with http:// or https://").default("https://ntfy.sh"),
    topic: text("Enter the topic").regex(/^[\w-]+$/, "A topic is letters, numbers, dashes and underscores"),
    token: optional,
  }),
  secrets: ["token"],
  url(fields) {
    const server = new URL(fields.server!)
    const query = new URLSearchParams()
    if (server.protocol === "http:") query.set("disabletls", "Yes")
    if (fields.token) query.set("token", fields.token)
    const extra = query.size ? `?${query}` : ""
    return `ntfy://${server.host}/${fields.topic}${extra}`
  },
}

const webhook: Service = {
  schema: z.object({ url: address("Enter the address, starting with http:// or https://") }),
  secrets: ["url"],
  url(fields) {
    const target = new URL(fields.url!)
    // Sent as JSON: { "title": ..., "message": ... }
    target.searchParams.set("template", "json")
    return `generic+${target.toString()}`
  },
}

const other: Service = {
  schema: z.object({ url: text("Paste a Shoutrrr address").regex(/^[a-z][a-z0-9+]*:\/\/\S+$/i, "A Shoutrrr address looks like service://...") }),
  secrets: ["url"],
  url: (fields) => fields.url!,
}

export const services: Record<NotifierService, Service> = { email, discord, ntfy, webhook, other }

// Every secret piece of an address, so none of them can show up in an error that is shown or logged.
export function secretsOf(url: string) {
  const found = new Set<string>()
  const add = (value: string | null | undefined) => {
    if (!value || value.length < 4) return
    found.add(value)
    found.add(encodeURIComponent(value))
    try {
      found.add(decodeURIComponent(value))
    } catch {
      // Not percent-encoded.
    }
  }
  const login = /^[a-z][a-z0-9+]*:\/\/([^@/?#]*)@/i.exec(url)?.[1]
  for (const part of login?.split(":") ?? []) add(part)
  const rest = url.replace(/^[a-z][a-z0-9+]*:\/\/([^@/?#]*@)?/i, "")
  const [path, query] = rest.split("?")
  for (const piece of (path ?? "").split("/").slice(1)) add(piece)
  for (const pair of (query ?? "").split("&")) add(pair.split("=")[1])
  return [...found].sort((a, b) => b.length - a.length)
}

export const scrub = (message: string, url: string) => secretsOf(url).reduce((clean, secret) => clean.replaceAll(secret, "***"), message)
