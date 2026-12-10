import PQueue from "p-queue"
import { z } from "zod"

export type ArrKind = "radarr" | "sonarr"

// What one app says it keeps track of, in that app's own paths.
export type Snapshot = {
  app: string
  version: string
  // The folders the app keeps its library in. `unmapped` lists the folders inside one that the app itself
  // says it has no title for. It is left out when the app doesn't say.
  roots: { path: string; unmapped?: string[] }[]
  // One folder for each movie or show.
  folders: string[]
  files: string[]
  // Downloads the app is still dealing with.
  queue: { title?: string; path?: string }[]
}

// A problem worth showing to the person who set the connection up. It never carries the key.
export class ConnectionError extends Error {}

export type Target = { url: string; key: string }

const names = { radarr: "Radarr", sonarr: "Sonarr" }
const status = z.object({ appName: z.string(), version: z.string() })
const rootFolder = z.object({ id: z.number(), path: z.string(), unmappedFolders: z.array(z.object({ path: z.string() })).nullish() })
const rootFolders = z.array(rootFolder)
const movies = z.array(z.object({ path: z.string(), movieFile: z.object({ path: z.string() }).nullish() }))
const series = z.array(z.object({ id: z.number(), path: z.string() }))
const episodeFiles = z.array(z.object({ path: z.string() }))
const queuePage = z.object({
  totalRecords: z.number(),
  records: z.array(z.object({ title: z.string().nullish(), outputPath: z.string().nullish() })),
})

export const trimmed = (url: string) => url.trim().replace(/\/+$/, "")

async function get<T>(kind: ArrKind, { url, key }: Target, path: string, schema: z.ZodType<T>): Promise<T> {
  const app = names[kind]
  let response: Response
  try {
    // The key goes in a header, so it can't end up in an address that gets logged.
    response = await fetch(`${trimmed(url)}/api/v3${path}`, {
      headers: { "X-Api-Key": key, accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    throw new ConnectionError(timedOut ? `${app} took too long to answer` : `Couldn't reach ${app} at ${trimmed(url)}`)
  }
  if (response.status === 401 || response.status === 403) throw new ConnectionError(`${app} turned the API key down`)
  const stranger = new ConnectionError(`That address didn't answer like ${app}. Check it, and any URL base`)
  if (response.status === 404) throw stranger
  if (!response.ok) throw new ConnectionError(`${app} answered with an error (${response.status})`)
  const body = await response.json().catch(() => {
    throw stranger
  })
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new ConnectionError(`${app} answered in a form Doctarr doesn't know`)
  return parsed.data
}

// Every page of the queue. A short page means the list changed while it was read, so nothing is trusted.
async function queue(kind: ArrKind, target: Target) {
  const unknown = kind === "radarr" ? "includeUnknownMovieItems" : "includeUnknownSeriesItems"
  const records: Snapshot["queue"] = []
  for (let page = 1; ; page++) {
    const answer = await get(kind, target, `/queue?page=${page}&pageSize=200&${unknown}=true`, queuePage)
    for (const record of answer.records) records.push({ title: record.title ?? undefined, path: record.outputPath ?? undefined })
    if (records.length >= answer.totalRecords) return records
    if (!answer.records.length) throw new ConnectionError(`${names[kind]}'s queue changed while it was being read. Try again`)
  }
}

export async function arrSnapshot(kind: ArrKind, target: Target): Promise<Snapshot> {
  const about = await get(kind, target, "/system/status", status)
  if (about.appName.toLowerCase() !== kind) throw new ConnectionError(`That address is ${about.appName}, not ${names[kind]}`)

  const roots = []
  for (const listed of await get(kind, target, "/rootfolder", rootFolders)) {
    // The list gives up on a slow disk after a few seconds and then names no unmapped folders. Asked for one at a time, it waits.
    const root = await get(kind, target, `/rootfolder/${listed.id}?timeout=false`, rootFolder).catch(() => listed)
    roots.push({ path: root.path, unmapped: root.unmappedFolders?.map((folder) => folder.path) })
  }
  const snapshot: Snapshot = { app: names[kind], version: about.version, roots, folders: [], files: [], queue: await queue(kind, target) }

  if (kind === "radarr") {
    for (const movie of await get(kind, target, "/movie", movies)) {
      snapshot.folders.push(movie.path)
      if (movie.movieFile) snapshot.files.push(movie.movieFile.path)
    }
    return snapshot
  }

  const shows = await get(kind, target, "/series", series)
  // Sonarr lists episode files one show at a time.
  const asking = new PQueue({ concurrency: 4 })
  const lists = await Promise.all(shows.map((show) => asking.add(() => get(kind, target, `/episodefile?seriesId=${show.id}`, episodeFiles))))
  for (const show of shows) snapshot.folders.push(show.path)
  for (const list of lists) for (const file of list ?? []) snapshot.files.push(file.path)
  return snapshot
}
