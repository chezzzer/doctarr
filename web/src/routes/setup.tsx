import { useQueryClient } from "@tanstack/react-query"
import type { Kind, Mode } from "@server/api/types.ts"
import { XIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { Navigate, useNavigate } from "react-router"
import { toast } from "sonner"
import { Wordmark } from "@/components/app-shell"
import { FolderBrowser } from "@/components/folder-browser"
import { KindToggle } from "@/components/kind-toggle"
import { ModePicker, ProfilePicker } from "@/components/pickers"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import { rootFoldersQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"

const steps = [
  { title: "Where is your library?", hint: "Add each folder of movies or shows. Nothing in them changes until you ask." },
  { title: "What do you watch on?", hint: "Files are checked against what it can play directly." },
  { title: "What may Doctarr do?", hint: "This goes for every folder you added. Settings can change it for each one." },
]

const guessKind = (path: string): Kind => (/tv|series|shows|sonarr|anime/i.test(path.split("/").pop() ?? "") ? "tv" : "movies")

type Folder = { path: string; kind: Kind }

export function Setup() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [fresh] = useState(() => !client.getQueryData(rootFoldersQuery.queryKey)?.length)
  const [step, setStep] = useState(0)
  const [folders, setFolders] = useState<Folder[]>([])
  const [profile, setProfile] = useState("")
  const [mode, setMode] = useState<Mode>("ask")
  const [saving, setSaving] = useState(false)

  if (!fresh && !saving) return <Navigate to="/" replace />

  const ready = [folders.length > 0, profile !== "", true][step]
  const last = step === steps.length - 1

  async function finish() {
    setSaving(true)
    try {
      // Adding a root folder starts its first scan.
      for (const folder of folders) await api("/rootfolder", "POST", { ...folder, profile, mode })
      await client.invalidateQueries({ queryKey: rootFoldersQuery.queryKey })
      navigate("/", { replace: true })
    } catch (error) {
      toast.error((error as Error).message)
      await client.invalidateQueries({ queryKey: rootFoldersQuery.queryKey })
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto flex min-h-svh w-full max-w-xl flex-col gap-8 px-4 py-8 sm:py-16">
      <header className="flex items-center justify-between">
        <Wordmark />
        <p className="text-muted-foreground tabular-nums">
          Step {step + 1} of {steps.length}
        </p>
      </header>

      <main className="flex flex-1 flex-col gap-5">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{steps[step]!.title}</h1>
          <p className="mt-1 max-w-prose text-muted-foreground">{steps[step]!.hint}</p>
        </div>

        {step === 0 && (
          <>
            <FolderBrowser
              taken={folders.map((folder) => folder.path)}
              onPick={(path) => setFolders((current) => [...current, { path, kind: guessKind(path) }])}
            />
            {folders.length > 0 && (
              <ul className="divide-y border-y">
                {folders.map((folder) => (
                  <li key={folder.path} className="flex items-center gap-2 py-2">
                    <code className="min-w-0 flex-1 truncate font-mono text-xs">{folder.path}</code>
                    <KindToggle
                      value={folder.kind}
                      onChange={(kind) => setFolders((current) => current.map((other) => (other.path === folder.path ? { ...other, kind } : other)))}
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${folder.path}`}
                      onClick={() => setFolders((current) => current.filter((other) => other.path !== folder.path))}
                    >
                      <XIcon />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {step === 1 && <ProfilePicker value={profile} onChange={setProfile} />}
        {step === 2 && <ModePicker value={mode} onChange={setMode} />}
      </main>

      <footer className="flex items-center justify-between">
        <Button variant="ghost" size="lg" disabled={step === 0 || saving} onClick={() => setStep(step - 1)} className={cn(step === 0 && "invisible")}>
          Back
        </Button>
        {last ? (
          <Button size="lg" disabled={saving} onClick={finish}>
            Start the first scan
          </Button>
        ) : (
          <Button size="lg" disabled={!ready} onClick={() => setStep(step + 1)}>
            Continue
          </Button>
        )}
      </footer>
    </div>
  )
}
