import type { QueryClient } from "@tanstack/react-query"
import type { Activity, Job, JobDetail, Overview, RootFolder, ServerEvent } from "@server/api/types.ts"
import ReconnectingWebSocket from "partysocket/ws"
import { toast } from "sonner"
import { api, base, sessionLost } from "@/lib/api"

type Listener = (live: boolean) => void

let live = false
const listeners = new Set<Listener>()

export const isLive = () => live

export function onLive(listener: Listener) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

// One socket for the whole app. Events patch the query cache where they carry the data,
// and mark lists stale where they don't. After a reconnect everything is read again from the API.
export function connect(client: QueryClient, open: (path: string) => void) {
  const stale = new Set<string>()
  let flush: ReturnType<typeof setTimeout> | undefined
  // Fixes that finished while others were still waiting behind them.
  let run = 0
  // Whether each fix seen on the socket is still waiting or running.
  const pending = new Map<number, boolean>()

  // A scan can send hundreds of events a second. Lists are refetched at most a few times a second.
  function refresh(...keys: string[]) {
    keys.forEach((key) => stale.add(key))
    flush ??= setTimeout(() => {
      flush = undefined
      for (const key of stale) client.invalidateQueries({ queryKey: [key] })
      stale.clear()
    }, 250)
  }

  function setScan(folder: RootFolder, event: Extract<ServerEvent, { type: "scan.progress" }>["data"]): RootFolder {
    if (folder.id !== event.rootFolderId) return folder
    return { ...folder, scan: event.scanning ? { done: event.done, total: event.total } : undefined }
  }

  function handle(event: ServerEvent) {
    switch (event.type) {
      case "scan.progress":
        client.setQueryData<Overview>(["overview"], (old) => old && { ...old, rootFolders: old.rootFolders.map((folder) => setScan(folder, event.data)) })
        client.setQueryData<RootFolder[]>(["rootfolders"], (old) => old?.map((folder) => setScan(folder, event.data)))
        if (!event.data.scanning) refresh("overview", "rootfolders", "issues")
        break
      case "job.progress": {
        const patch = (job: Job) => (job.id === event.data.id ? { ...job, ...event.data, status: "running" as const } : job)
        client.setQueryData<Job[]>(["queue"], (old) => old?.map(patch))
        client.setQueryData<JobDetail>(["job", event.data.id], (old) => old && { ...old, ...event.data })
        break
      }
      case "job.updated": {
        const { id, status, name, original } = event.data
        refresh("queue", "history", "job", "issues", "overview", "recyclebin", "automatic")
        // A run of fixes gets one toast when it ends, not one for each file.
        // The cached queue lags behind the socket, so it only speaks for fixes queued before this page opened.
        const ended = status !== "queued" && status !== "running"
        pending.set(id, !ended)
        const others =
          [...pending.values()].some(Boolean) ||
          (client.getQueryData<Job[]>(["queue"]) ?? []).some((job) => !pending.has(job.id))
        // A fix nobody asked for is in Activity and in the notifications, not in a toast for each file.
        const fixed = status === "done" && original === "kept" && event.data.origin !== "auto"
        if (fixed && (others || run > 0)) run++
        else if (fixed) {
          toast.success(`Fixed ${name}`, {
            duration: 10_000,
            action: {
              label: "Undo",
              onClick: () =>
                api(`/job/${id}/restore`, "POST").then(
                  () => toast.success(`Restored ${name}`),
                  (error: Error) => toast.error(error.message),
                ),
            },
          })
        }
        if (run > 0 && !others && ended) {
          toast.success(run === 1 ? "Fixed 1 file" : `Fixed ${run.toLocaleString()} files`, {
            duration: 10_000,
            action: { label: "Review", onClick: () => open("/activity") },
          })
          run = 0
        }
        break
      }
      case "job.failed":
        toast.error("Fix failed", {
          description: event.data.error,
          action: { label: "See why", onClick: () => open(`/activity?job=${event.data.id}`) },
        })
        break
      case "job.verified":
      case "job.swapped":
        refresh("job")
        break
      case "issue.created":
      case "issue.changed":
        refresh("issues", "overview", "automatic")
        break
      case "rootfolder.changed":
        refresh("rootfolders", "overview", "issues", "connections", "automatic")
        break
      case "automatic.changed":
        refresh("automatic")
        break
      case "connection.changed":
        refresh("connections", "untracked")
        break
      case "notifier.changed":
        refresh("notifiers")
        break
      case "bin.changed":
        refresh("recyclebin", "untracked", "overview")
        break
      case "activity":
        client.setQueryData<Activity[]>(["activity"], (old) => old && [event.data, ...old].slice(0, 12))
        break
    }
  }

  const socket = new ReconnectingWebSocket(`${location.origin.replace(/^http/, "ws")}${base}/ws`, undefined, { maxReconnectionDelay: 5000 })
  let connectedBefore = false

  const setLive = (value: boolean) => {
    live = value
    listeners.forEach((listener) => listener(value))
  }

  socket.addEventListener("open", () => {
    if (connectedBefore) client.invalidateQueries()
    connectedBefore = true
    setLive(true)
  })
  socket.addEventListener("close", (event) => {
    setLive(false)
    // The server closes the socket this way when the session behind it is no longer good.
    if (event.code === 4401) sessionLost()
  })
  socket.addEventListener("message", (message) => handle(JSON.parse(String(message.data)) as ServerEvent))
  return () => socket.close()
}
