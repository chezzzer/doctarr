import { z } from "zod"
import { canonical } from "../languages.ts"
import { profiles } from "../profiles/index.ts"

// Kept under one code for each language, whichever of its codes was sent.
const language = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}$/, "Language must be a two or three letter code, like eng")
  .transform(canonical)

const rootFields = {
  name: z.string().trim().max(60).optional(),
  kind: z.enum(["movies", "tv"], "Kind must be movies or tv"),
  profile: z.string().refine((id) => profiles.some((profile) => profile.id === id), "Unknown device profile"),
  mode: z.enum(["report", "ask", "auto"], "Mode must be report, ask or auto"),
  language,
}

// The default lives here only. On the partial schema below it would overwrite the saved language on every change.
export const rootFolderInput = z.object({ path: z.string().startsWith("/", "Choose a folder"), ...rootFields, language: language.default("eng") })
export const rootFolderChanges = z.object(rootFields).partial()

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Give each time as hours and minutes, like 01:00")

export const settingsChanges = z
  .object({
    recycleDays: z.number().int().min(1, "Keep originals for 1 to 365 days").max(365, "Keep originals for 1 to 365 days"),
    allowHardlinks: z.boolean(),
    untrackedDays: z.number().int().min(0, "Leave new files alone for 0 to 365 days").max(365, "Leave new files alone for 0 to 365 days"),
    downloadFolders: z.array(z.string().startsWith("/", "Choose a folder")).max(50),
    automaticHours: z
      .object({ from: clock, to: clock })
      .refine((hours) => hours.from !== hours.to, "The hours have to start and end at different times")
      .nullable(),
  })
  .partial()

const connectionFields = {
  name: z.string().trim().max(60).optional(),
  url: z.string().trim().regex(/^https?:\/\/[^\s/]+/i, "The address starts with http:// or https://"),
  key: z.string().trim().max(200).optional(),
}
const connectionKind = z.enum(["radarr", "sonarr"], "Pick Radarr or Sonarr")
export const connectionInput = z.object({ kind: connectionKind, ...connectionFields, key: z.string().trim().min(1, "Enter the API key").max(200) })
export const connectionChanges = z.object(connectionFields).partial()
export const connectionTest = z.object({ id: z.number().int().optional(), kind: connectionKind, ...connectionFields })

const notifierService = z.enum(["email", "discord", "ntfy", "webhook", "other"])
const notifierFields = z.record(z.string().max(40), z.string().max(2000))
const notifierEvents = z.array(z.enum(["problems", "fixed", "failed", "warnings"])).min(1, "Choose what to be told about")
export const notifierInput = z.object({
  name: z.string().trim().max(80).optional(),
  service: notifierService,
  fields: notifierFields,
  events: notifierEvents,
  enabled: z.boolean().optional(),
})
export const notifierChanges = notifierInput.partial()
export const notifierTest = z.object({ id: z.number().int().optional(), service: notifierService.optional(), fields: notifierFields.optional() })

export const ruleParams = z.object({ rule: z.string().max(80) })
export const approveRequest = z.object({ ids: z.array(z.number().int()).max(50).optional() })

export const removeRequest = z.object({
  items: z.array(z.object({ path: z.string().startsWith("/"), size: z.number(), changedAt: z.number() })).min(1, "Choose what to remove").max(5000),
})
export const binRequest = z.object({
  items: z.array(z.object({ from: z.enum(["fix", "untracked"]), id: z.number().int() })).min(1, "Choose something in the Recycling Bin").max(5000),
})

export const fixRequest = z.union([z.object({ all: z.literal(true) }), z.object({ ids: z.array(z.number().int()).min(1) })], "Send the ids of the issues to fix")
export const issueChanges = z.object({ status: z.enum(["open", "ignored"]) })
export const command = z.object({ name: z.literal("RescanFolders", "Unknown command"), rootFolderId: z.number().int().optional() })

export const idParams = z.object({ id: z.coerce.number().int() })
export const againQuery = z.object({ again: z.stringbool().default(false) })
export const browseQuery = z.object({ path: z.string().optional() })
export const limitQuery = (fallback: number, most: number) => z.object({ limit: z.coerce.number().int().min(1).max(most).default(fallback) })
