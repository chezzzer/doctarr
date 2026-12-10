import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type {
  Account,
  Activity,
  Automatic,
  BinRequest,
  BinResult,
  Connection,
  ConnectionCheck,
  ConnectionInput,
  Directory,
  FixRequest,
  FixResponse,
  Issue,
  IssueDetail,
  Job,
  JobDetail,
  Language,
  Notifier,
  NotifierInput,
  NotifierTest,
  Overview,
  Profile,
  RecycleBin,
  RemoveRequest,
  RemoveResult,
  RootFolder,
  RootFolderInput,
  Rule,
  Settings,
  Status,
  Untracked,
} from "@server/api/types.ts"
import { toast } from "sonner"
import { api, initialize } from "@/lib/api"

export const initQuery = queryOptions({ queryKey: ["init"], queryFn: initialize, staleTime: Infinity })
export const accountQuery = queryOptions({ queryKey: ["account"], queryFn: () => api<Account>("/account") })
export const overviewQuery = queryOptions({ queryKey: ["overview"], queryFn: () => api<Overview>("/overview") })
export const rootFoldersQuery = queryOptions({ queryKey: ["rootfolders"], queryFn: () => api<RootFolder[]>("/rootfolder") })
export const issuesQuery = queryOptions({ queryKey: ["issues"], queryFn: () => api<Issue[]>("/issue") })
export const issueQuery = (id: number) => queryOptions({ queryKey: ["issues", id], queryFn: () => api<IssueDetail>(`/issue/${id}`) })
export const queueQuery = queryOptions({ queryKey: ["queue"], queryFn: () => api<Job[]>("/queue") })
export const historyQuery = queryOptions({ queryKey: ["history"], queryFn: () => api<Job[]>("/history?limit=100") })
export const jobQuery = (id: number) => queryOptions({ queryKey: ["job", id], queryFn: () => api<JobDetail>(`/job/${id}`) })
export const activityQuery = queryOptions({ queryKey: ["activity"], queryFn: () => api<Activity[]>("/activity?limit=12") })
export const profilesQuery = queryOptions({ queryKey: ["profiles"], queryFn: () => api<Profile[]>("/profile"), staleTime: Infinity })
export const languagesQuery = queryOptions({ queryKey: ["languages"], queryFn: () => api<Language[]>("/language"), staleTime: Infinity })
export const settingsQuery = queryOptions({ queryKey: ["settings"], queryFn: () => api<Settings>("/config") })
export const statusQuery = queryOptions({ queryKey: ["status"], queryFn: () => api<Status>("/system/status"), staleTime: Infinity })
export const browseQuery = (path?: string) =>
  queryOptions({
    queryKey: ["filesystem", path ?? ""],
    queryFn: () => api<Directory>(`/filesystem${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  })

export const connectionsQuery = queryOptions({ queryKey: ["connections"], queryFn: () => api<Connection[]>("/connection") })
// The other app is asked at most every few minutes, so this stays as it is until something changes.
export const connectionCheckQuery = (id: number) =>
  queryOptions({ queryKey: ["connections", id], queryFn: () => api<ConnectionCheck>(`/connection/${id}/check`), retry: false, staleTime: 60_000 })

// Making this list reads every folder the connected apps keep, so it is kept for a while and refreshed on request.
export const untrackedQuery = queryOptions({ queryKey: ["untracked"], queryFn: () => api<Untracked>("/untracked"), staleTime: 5 * 60_000 })

// Asked again each minute, because it carries the server's clock and whether the hours are open.
export const automaticQuery = queryOptions({ queryKey: ["automatic"], queryFn: () => api<Automatic>("/automatic"), refetchInterval: 60_000 })

export const notifiersQuery = queryOptions({ queryKey: ["notifiers"], queryFn: () => api<Notifier[]>("/notifier") })

export const recycleBinQuery = queryOptions({ queryKey: ["recyclebin"], queryFn: () => api<RecycleBin>("/recyclebin") })

const failed = (error: Error) => toast.error(error.message)

// The WebSocket refreshes lists after every change, so mutations only need to report failure.
export function useFix() {
  return useMutation({
    mutationFn: (request: FixRequest) => api<FixResponse>("/issue/fix", "POST", request),
    onSuccess({ skipped }) {
      if (skipped.length) toast.warning(skipped.length === 1 ? skipped[0]!.reason : `${skipped.length} files were skipped`)
    },
    onError: failed,
  })
}

export function useSetIssueStatus() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: number; status: Issue["status"] }) => api<IssueDetail>(`/issue/${id}`, "PUT", { status }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["issues"] }),
    onError: failed,
  })
}

export function useRestore() {
  return useMutation({
    mutationFn: (id: number) => api<JobDetail>(`/job/${id}/restore`, "POST"),
    onSuccess: (job) => toast.success(`Restored ${job.name}`),
    onError: failed,
  })
}

export function useConfirm() {
  return useMutation({
    mutationFn: (id: number) => api<JobDetail>(`/job/${id}/confirm`, "POST"),
    onSuccess: (job) => toast.success(`Confirmed ${job.name} as good`),
    onError: failed,
  })
}

export const useCancel = () => useMutation({ mutationFn: (id: number) => api<void>(`/job/${id}`, "DELETE"), onError: failed })

export function useRescan() {
  return useMutation({
    mutationFn: (rootFolderId?: number) => api("/command", "POST", { name: "RescanFolders", rootFolderId }),
    onError: failed,
  })
}

export function useSaveRootFolder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...fields }: Partial<RootFolderInput> & { id?: number }) =>
      id === undefined ? api<RootFolder>("/rootfolder", "POST", fields) : api<RootFolder>(`/rootfolder/${id}`, "PUT", fields),
    onSuccess: () => client.invalidateQueries({ queryKey: ["rootfolders"] }),
    onError: failed,
  })
}

export function useRemoveRootFolder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api<void>(`/rootfolder/${id}`, "DELETE"),
    onSuccess: () => client.invalidateQueries({ queryKey: ["rootfolders"] }),
    onError: failed,
  })
}

export const useTestConnection = () =>
  useMutation({ mutationFn: (fields: ConnectionInput & { id?: number }) => api<ConnectionCheck>("/connection/test", "POST", fields) })

export function useSaveConnection() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, kind, ...fields }: ConnectionInput & { id?: number }) =>
      id === undefined ? api<Connection>("/connection", "POST", { kind, ...fields }) : api<Connection>(`/connection/${id}`, "PUT", fields),
    onSuccess: () => client.invalidateQueries({ queryKey: ["connections"] }),
  })
}

export function useRemoveConnection() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api<void>(`/connection/${id}`, "DELETE"),
    onSuccess: () => client.invalidateQueries({ queryKey: ["connections"] }),
    onError: failed,
  })
}

// Starts the trial fixes that were shown, and nothing else.
export const useApproveTrial = () =>
  useMutation({ mutationFn: ({ rule, ids }: { rule: string; ids: number[] }) => api<{ queued: number[] }>(`/automatic/${rule}/approve`, "POST", { ids }) })

export const useAutomaticAction = () =>
  useMutation({ mutationFn: ({ rule, action }: { rule: string; action: "resume" | "reset" }) => api<void>(`/automatic/${rule}/${action}`, "POST") })

export const useTestNotifier = () => useMutation({ mutationFn: (fields: NotifierTest) => api<{ sent: boolean }>("/notifier/test", "POST", fields) })

export function useSaveNotifier() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...fields }: Partial<NotifierInput> & { id?: number }) =>
      id === undefined ? api<Notifier>("/notifier", "POST", fields) : api<Notifier>(`/notifier/${id}`, "PUT", fields),
    onSuccess: () => client.invalidateQueries({ queryKey: ["notifiers"] }),
  })
}

export function useRemoveNotifier() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api<void>(`/notifier/${id}`, "DELETE"),
    onSuccess: () => client.invalidateQueries({ queryKey: ["notifiers"] }),
    onError: failed,
  })
}

// Asks the other app again now, instead of showing what it said a few minutes ago.
export function useAskAgain() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api<ConnectionCheck>(`/connection/${id}/check?again=true`),
    onSuccess: (check, id) => client.setQueryData(connectionCheckQuery(id).queryKey, check),
    onError: failed,
  })
}

// Asks every connected app afresh and reads the folders again.
export function useCheckUntracked() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<Untracked>("/untracked?again=true"),
    onSuccess: (list) => client.setQueryData(untrackedQuery.queryKey, list),
    onError: failed,
  })
}

// Moves untracked things to the Recycling Bin. The server looks each one up again and skips any that changed.
export function useRemoveUntracked() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: RemoveRequest) => api<RemoveResult>("/untracked/remove", "POST", request),
    onSettled: () => client.invalidateQueries({ queryKey: ["untracked"] }),
    onError: failed,
  })
}

export function useBinAction(action: "restore" | "delete") {
  return useMutation({ mutationFn: (request: BinRequest) => api<BinResult>(`/recyclebin/${action}`, "POST", request), onError: failed })
}

export function useSaveSettings() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (changes: Partial<Settings>) => api<Settings>("/config", "PUT", changes),
    onSuccess(settings) {
      client.setQueryData(settingsQuery.queryKey, settings)
      client.invalidateQueries({ queryKey: ["untracked"] })
    },
    onError: failed,
  })
}

export function useSaveEmail() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (email: string) => api<Account>("/account", "PUT", { email }),
    onSuccess(account) {
      client.setQueryData(accountQuery.queryKey, account)
      toast.success("Email changed")
    },
    onError: failed,
  })
}

// The device a root folder is checked against, by name, for copy like "Plays on Samsung TV".
export function useDevice(rootFolderId?: number) {
  const { data: folders } = useQuery(rootFoldersQuery)
  const { data: profiles } = useQuery(profilesQuery)
  const folder = folders?.find((candidate) => candidate.id === rootFolderId)
  return profiles?.find((profile) => profile.id === folder?.profile)?.name ?? "this device"
}

export const rulesQuery = queryOptions({ queryKey: ["rules"], queryFn: () => api<Rule[]>("/rule"), staleTime: Infinity })
