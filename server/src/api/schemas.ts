import { z } from "zod"
import { profiles } from "../profiles/index.ts"

const language = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}$/, "Language must be a two or three letter code, like eng")

const rootFields = {
  name: z.string().trim().max(60).optional(),
  kind: z.enum(["movies", "tv"], "Kind must be movies or tv"),
  profile: z.string().refine((id) => profiles.some((profile) => profile.id === id), "Unknown device profile"),
  mode: z.enum(["report", "ask"], "Mode must be report or ask"),
  language,
}

// The default lives here only. On the partial schema below it would overwrite the saved language on every change.
export const rootFolderInput = z.object({ path: z.string().startsWith("/", "Choose a folder"), ...rootFields, language: language.default("eng") })
export const rootFolderChanges = z.object(rootFields).partial()

export const settingsChanges = z
  .object({
    recycleDays: z.number().int().min(1, "Keep originals for 1 to 365 days").max(365, "Keep originals for 1 to 365 days"),
    allowHardlinks: z.boolean(),
  })
  .partial()

export const fixRequest = z.union([z.object({ all: z.literal(true) }), z.object({ ids: z.array(z.number().int()).min(1) })], "Send the ids of the issues to fix")
export const issueChanges = z.object({ status: z.enum(["open", "ignored"]) })
export const command = z.object({ name: z.literal("RescanFolders", "Unknown command"), rootFolderId: z.number().int().optional() })

export const idParams = z.object({ id: z.coerce.number().int() })
export const browseQuery = z.object({ path: z.string().optional() })
export const limitQuery = (fallback: number, most: number) => z.object({ limit: z.coerce.number().int().min(1).max(most).default(fallback) })
