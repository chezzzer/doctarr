import { useQueryClient } from "@tanstack/react-query"
import type { Kind, Mode } from "@server/api/types.ts"
import { ArrowLeftIcon, ArrowRightIcon, FolderIcon, HeartbeatIcon, XIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { Navigate, useNavigate } from "react-router"
import { toast } from "sonner"
import { FolderBrowser } from "@/components/folder-browser"
import { KindToggle } from "@/components/kind-toggle"
import { ModePicker, ProfilePicker } from "@/components/pickers"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import { rootFoldersQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"

const steps = [
  { title: "Where is your library?", hint: "Pick each folder that holds movies or shows. Doctarr only reads them until you tell it to fix something." },
  { title: "What do you watch on?", hint: "Files are checked against what this device can play by itself. You can change it later, per folder." },
  { title: "What may Doctarr do?", hint: "This applies to every folder you picked. You can change it later, per folder." },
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
      <header className="flex items-center gap-2">
        <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <HeartbeatIcon weight="bold" className="size-4.5" />
        </span>
        <span className="text-base font-semibold tracking-tight">Doctarr</span>
      </header>

      <ol className="flex gap-2" aria-label="Setup steps">
        {steps.map((_, index) => (
          <li key={index} className="flex-1" aria-current={index === step ? "step" : undefined}>
            <div className={cn("h-1 rounded-full transition-colors", index <= step ? "bg-primary" : "bg-muted")} />
          </li>
        ))}
      </ol>

      <main className="flex flex-1 flex-col gap-5">
        <div>
          <p className="text-muted-foreground">
            Step {step + 1} of {steps.length}
          </p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{steps[step]!.title}</h1>
          <p className="mt-1.5 max-w-prose text-muted-foreground">{steps[step]!.hint}</p>
        </div>

        {step === 0 && (
          <>
            <FolderBrowser
              taken={folders.map((folder) => folder.path)}
              onPick={(path) => setFolders((current) => [...current, { path, kind: guessKind(path) }])}
            />
            {folders.length > 0 && (
              <ul className="flex flex-col gap-2">
                {folders.map((folder) => (
                  <li key={folder.path} className="flex items-center gap-2 rounded-lg border px-3 py-2">
                    <FolderIcon weight="fill" className="size-4 shrink-0 text-primary dark:text-sidebar-primary" />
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
          <ArrowLeftIcon data-icon="inline-start" />
          Back
        </Button>
        {last ? (
          <Button size="lg" disabled={saving} onClick={finish}>
            Start the first scan
          </Button>
        ) : (
          <Button size="lg" disabled={!ready} onClick={() => setStep(step + 1)}>
            Continue
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
        )}
      </footer>
    </div>
  )
}
