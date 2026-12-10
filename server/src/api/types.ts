// The shapes the API and the WebSocket send. The web app imports these, so this file imports nothing.

export type Mode = "report" | "ask" | "auto"
export type Kind = "movies" | "tv"
export type Severity = "error" | "warning" | "info"

export type Status = {
  version: string
  urlBase: string
  startedAt: number
  ffmpeg: string
  mkvpropedit: string
  user: number
  group: number
  settleSeconds: number
}

// Read by the dashboard before anyone has signed in.
export type Initialize = {
  urlBase: string
  version: string
  // False when the login is turned off for this install.
  login: boolean
  // Whether a password has been set yet.
  account: boolean
  signedIn: boolean
}

export type Account = { email: string }

export type ConnectionKind = "radarr" | "sonarr"

// The API key is never sent back. To change it, send a new one.
export type Connection = { id: number; kind: ConnectionKind; name: string; url: string }

export type ConnectionInput = { kind: ConnectionKind; name?: string; url: string; key?: string }

// One of the other app's library folders, and where it was found here.
export type ConnectionFolder = {
  // The folder as the other app names it, and how many files it tracks there.
  remote: string
  tracked: number
  // The local folder that holds the same files, and how many of them are in it. Left out when none was found.
  local?: string
  found?: number
  // Set when that local folder is already a root folder.
  rootFolderId?: number
}

export type ConnectionCheck = { app: string; version: string; titles: number; files: number; folders: ConnectionFolder[] }

// Something in a folder another app keeps that none of the connected apps track.
export type UntrackedItem = {
  path: string
  name: string
  // The library or download folder it is in. A file in a tracked title's folder also names that folder.
  root: string
  inside?: string
  kind: "folder" | "file"
  from: "library" | "downloads"
  // A download whose every video is also hardlinked somewhere else, usually into the library. Removing it frees no space.
  copy?: boolean
  // A download whose every video is the size of a file an app tracks, so it was most likely imported by copying.
  imported?: boolean
  size: number
  // The files in it, and how many of them are video.
  files: number
  videos: number
  changedAt: number
}

// One folder the connected apps keep, and how the look through it went.
export type UntrackedFolder = {
  // Where the folder is here. Left out when it wasn't found.
  path?: string
  // The apps that keep it, and what each calls it. A download folder has none.
  apps: { id: number; name: string; remote: string }[]
  downloads?: boolean
  // Why nothing in it is listed, when that is so.
  problem?: string
  items: number
  // Left out because it changed too recently or is still in an app's queue.
  recent: number
  // Left out because the app doesn't call the folder unmapped itself, so the two don't agree.
  held: number
}

export type Untracked = {
  checkedAt: number
  // Set when nothing can be listed at all.
  problem?: string
  folders: UntrackedFolder[]
  items: UntrackedItem[]
}

export type RemoveRequest = { items: { path: string; size: number; changedAt: number }[] }

export type RemoveResult = {
  removed: { id: number; path: string; name: string; size: number }[]
  skipped: { path: string; name: string; reason: string }[]
}

// Something waiting in a Recycling Bin: the original a fix replaced, or something removed as untracked.
export type BinItem = {
  from: "fix" | "untracked"
  // The fix's id, or the removal's.
  id: number
  name: string
  // Where it was, and where restoring puts it back.
  path: string
  kind: "folder" | "file"
  size: number
  files: number
  at: number
  expiresAt: number
}

export type RecycleBin = { days: number; bytes: number; items: BinItem[] }

export type BinRequest = { items: { from: BinItem["from"]; id: number }[] }
export type BinResult = { done: number; failed: { from: BinItem["from"]; id: number; reason: string }[] }

// The part of the day automatic fixes may start in, as 24-hour clock times on the server. A window may run past midnight.
export type Hours = { from: string; to: string }

export type Settings = { recycleDays: number; allowHardlinks: boolean; untrackedDays: number; downloadFolders: string[]; automaticHours: Hours | null }

export type Profile = { id: string; name: string; summary: string }

export type Rule = { id: string; name: string; description: string }

// `also` holds the other codes the same language goes by, so a search for "fr" or "fre" finds French.
export type Language = { code: string; name: string; also: string[] }

export type Directory = { path: string; parent?: string; directories: { name: string; path: string }[] }

export type RootFolderInput = { path: string; name?: string; kind: Kind; profile: string; mode: Mode; language?: string }

export type RootFolder = {
  id: number
  path: string
  name: string
  kind: Kind
  profile: string
  mode: Mode
  language: string
  accessible: boolean
  files: number
  healthy: number
  unreadable: number
  issues: Record<Severity, number>
  fixable: number
  // Present only while a scan of this folder is running.
  scan?: { done: number; total: number }
  scannedAt?: number
  freeSpace?: number
  totalSpace?: number
}

export type Overview = {
  rootFolders: RootFolder[]
  // `held` counts issues that have a fix which report mode keeps from running.
  rules: (Rule & { count: number; fixable: number; held: number; severity: Severity })[]
  fixable: { count: number; bytes: number; seconds: number; measured: boolean }
  held: number
  recycle: { count: number; bytes: number; days: number }
  fixed: number
}

export type Activity = {
  id: number
  at: number
  kind: "scan" | "fixed" | "failed" | "restored" | "confirmed" | "folder" | "warning" | "removed" | "automatic"
  message: string
  rootFolderId?: number
  jobId?: number
}

export type Track = {
  type: "video" | "audio" | "subtitle" | "attachment" | "data"
  label: string
  language?: string
  title?: string
  default: boolean
  forced: boolean
  // Audio only: whether the root folder's device plays this track as it is.
  playable?: boolean
  change?: "added" | "moved" | "flags"
}

export type Tracks = { before: Track[]; after?: Track[] }

export type JobState = "queued" | "running" | "done" | "failed" | "cancelled"

export type Issue = {
  id: number
  rootFolderId: number
  path: string
  name: string
  rule: string
  severity: Severity
  title: string
  fixable: boolean
  blocked?: "hardlinked"
  status: "open" | "ignored"
  size: number
  createdAt: number
  job?: { id: number; status: JobState }
  // The last fix for this file, when it failed and the file has not changed since.
  failedJob?: number
}

export type IssueDetail = Issue & {
  detail: string
  ruleName: string
  summary?: string
  kind?: "rewrite" | "flags"
  folder: string
  duration: number
  mode: Mode
  tracks: Tracks
  estimate?: { seconds: number; measured: boolean; bytes: number }
  recycleDays: number
}

export type Check = { id: string; label: string; ok: boolean; detail?: string }

export type Job = {
  id: number
  rootFolderId?: number
  path: string
  name: string
  rule: string
  title: string
  summary: string
  kind: "rewrite" | "flags"
  status: JobState
  phase?: "building" | "verifying" | "swapping"
  progress: number
  bytesPerSecond?: number
  eta?: number
  size: number
  error?: string
  // Set when the fix came from a folder that fixes automatically: one of the first that waited for an OK, or one started unasked.
  origin?: "trial" | "auto"
  // What became of the file as it was before the fix.
  original?: "kept" | "restored" | "confirmed" | "expired"
  expiresAt?: number
  createdAt: number
  startedAt?: number
  finishedAt?: number
}

export type JobDetail = Job & {
  command?: string
  log: string[]
  checks: Check[]
  tracks?: Tracks
  recyclePath?: string
}

export type FixRequest = { ids?: number[]; all?: boolean }
export type FixResponse = { queued: number[]; skipped: { id: number; reason: string }[] }

// How one rule stands in the folders that fix automatically.
export type AutomaticRule = {
  rule: string
  name: string
  // On trial until enough of its fixes have had an OK and finished. Paused when something went wrong.
  state: "trial" | "trusted" | "paused"
  passed: number
  running: number
  // The fixes next in line, which start only with an OK.
  waiting: { issueId: number; rootFolderId: number; name: string; folder: string; size: number; kind: "rewrite" | "flags"; summary: string }[]
  // Everything this rule could fix in the automatic folders right now.
  remaining: number
  reason?: string
  trustedAt?: number
}
// `hours.open` says whether automatic fixes may start right now. `clock` is the server's own time of day, which is what the hours are read against.
export type Automatic = { on: boolean; needed: number; rules: AutomaticRule[]; shortOfSpace: string[]; hours: (Hours & { open: boolean }) | null; clock: string; timeZone: string }

export type NotifyEvent = "problems" | "fixed" | "failed" | "warnings"
export type NotifierService = "email" | "discord" | "ntfy" | "webhook" | "other"

export type Notifier = {
  id: number
  name: string
  service: NotifierService
  enabled: boolean
  events: NotifyEvent[]
  // What was entered, without the secret parts.
  fields: Record<string, string>
  // The secret parts that are saved, by name. Their values are never sent back.
  secrets: string[]
  // When a message was last tried, and what went wrong if it didn't go.
  lastAt?: number
  lastError?: string
}
// A secret left empty keeps the saved one.
export type NotifierInput = { name?: string; service: NotifierService; fields: Record<string, string>; events: NotifyEvent[]; enabled?: boolean }
export type NotifierTest = { id?: number; service?: NotifierService; fields?: Record<string, string> }

export type Events = {
  hello: { version: string }
  activity: Activity
  "scan.progress": { rootFolderId: number; scanning: boolean; done: number; total: number }
  "issue.created": { id: number; rootFolderId: number; rule: string; path: string }
  "issue.changed": { id: number; rootFolderId: number }
  "job.updated": { id: number; status: JobState; name: string; original?: Job["original"]; origin?: Job["origin"] }
  "job.progress": { id: number; phase: NonNullable<Job["phase"]>; progress: number; bytesPerSecond?: number; eta?: number }
  "job.verified": { id: number }
  "job.swapped": { id: number }
  "job.failed": { id: number; error: string }
  "rootfolder.changed": { id: number }
  "connection.changed": { id: number }
  "bin.changed": Record<string, never>
  "notifier.changed": { id: number }
  "automatic.changed": Record<string, never>
}

export type ServerEvent = { [K in keyof Events]: { type: K; data: Events[K] } }[keyof Events]
