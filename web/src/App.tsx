import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { Navigate, Route, Routes, useNavigate } from "react-router"
import { AppShell } from "@/components/app-shell"
import { Spinner } from "@/components/ui/spinner"
import { onSessionLost } from "@/lib/api"
import { initQuery, rootFoldersQuery } from "@/lib/queries"
import { connect } from "@/lib/ws"
import { Activity } from "@/routes/activity"
import { Issues } from "@/routes/issues"
import { Login } from "@/routes/login"
import { Overview } from "@/routes/overview"
import { RecycleBin } from "@/routes/recycle-bin"
import { Settings } from "@/routes/settings"
import { Setup } from "@/routes/setup"
import { Untracked } from "@/routes/untracked"

function Waiting({ error }: { error: Error | null }) {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-2 p-6 text-center">
      {error ? (
        <>
          <p className="text-sm font-medium">Can't reach Doctarr</p>
          <p className="text-muted-foreground">{error.message}. Trying again.</p>
        </>
      ) : (
        <Spinner className="size-5 text-muted-foreground" />
      )}
    </div>
  )
}

// Everything behind the login. The live socket is only opened once someone is through it.
function Dashboard() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const go = useRef(navigate)
  useEffect(() => {
    go.current = navigate
  })
  useEffect(() => connect(client, (path) => go.current(path)), [client])

  const { data: folders, error } = useQuery(rootFoldersQuery)
  if (!folders) return <Waiting error={error} />

  return (
    <Routes>
      <Route path="setup" element={<Setup />} />
      <Route element={folders.length ? <AppShell /> : <Navigate to="/setup" replace />}>
        <Route index element={<Overview />} />
        <Route path="issues" element={<Issues />} />
        <Route path="untracked" element={<Untracked />} />
        <Route path="activity" element={<Activity />} />
        <Route path="recyclebin" element={<RecycleBin />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  const client = useQueryClient()
  const { data: init, error } = useQuery(initQuery)
  // A session that has ended is noticed by whichever request hits it first.
  useEffect(() => onSessionLost(() => void client.invalidateQueries({ queryKey: initQuery.queryKey })), [client])

  if (!init) return <Waiting error={error} />
  if (!init.signedIn) return <Login account={init.account} />
  return <Dashboard />
}
