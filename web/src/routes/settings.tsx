import { useQuery } from "@tanstack/react-query"
import type { Kind, Mode, RootFolder } from "@server/api/types.ts"
import { ArrowsClockwiseIcon, CopyIcon, PencilSimpleIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { toast } from "sonner"
import { FolderBrowser } from "@/components/folder-browser"
import { KindToggle } from "@/components/kind-toggle"
import { ModePicker, ProfilePicker, modes } from "@/components/pickers"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { apiKey } from "@/lib/api"
import { ago, bytes, count } from "@/lib/format"
import { useNow } from "@/lib/now"
import {
  profilesQuery,
  rootFoldersQuery,
  settingsQuery,
  statusQuery,
  useRemoveRootFolder,
  useRescan,
  useSaveRootFolder,
  useSaveSettings,
} from "@/lib/queries"

type Draft = { id?: number; path: string; name: string; kind: Kind; profile: string; mode: Mode; language: string }

const blank: Draft = { path: "", name: "", kind: "movies", profile: "", mode: "ask", language: "eng" }

// Adds a root folder, or edits one. The path of an existing folder can't change: remove it and add the new one.
function FolderDialog({ draft, taken, onClose }: { draft: Draft; taken: string[]; onClose: () => void }) {
  const [fields, setFields] = useState(draft)
  const save = useSaveRootFolder()
  const adding = draft.id === undefined
  const set = (changes: Partial<Draft>) => setFields((current) => ({ ...current, ...changes }))
  const ready = fields.path !== "" && fields.profile !== "" && /^[a-z]{2,3}$/.test(fields.language)

  function submit() {
    const { id, path, name, ...rest } = fields
    save.mutate(adding ? { path, name: name || undefined, ...rest } : { id, name, ...rest }, { onSuccess: onClose })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{adding ? "Add a root folder" : `Edit ${draft.name}`}</DialogTitle>
          <DialogDescription>{adding ? "Doctarr starts checking it as soon as it is added." : <code className="font-mono">{draft.path}</code>}</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          {adding &&
            (fields.path ? (
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel>Folder</FieldLabel>
                  <code className="font-mono break-all">{fields.path}</code>
                </FieldContent>
                <Button variant="outline" onClick={() => set({ path: "" })}>
                  Change
                </Button>
              </Field>
            ) : (
              <FolderBrowser taken={taken} onPick={(path) => set({ path, kind: /tv|series|shows|sonarr|anime/i.test(path) ? "tv" : "movies" })} />
            ))}
          <Field>
            <FieldLabel htmlFor="folder-name">Name</FieldLabel>
            <Input id="folder-name" value={fields.name} onChange={(event) => set({ name: event.target.value })} placeholder={adding ? "Taken from the folder if left empty" : undefined} />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel>Holds</FieldLabel>
            </FieldContent>
            <KindToggle value={fields.kind} onChange={(kind) => set({ kind })} />
          </Field>
          <Field>
            <FieldLabel>Device</FieldLabel>
            <ProfilePicker value={fields.profile} onChange={(profile) => set({ profile })} />
          </Field>
          <Field>
            <FieldLabel>Mode</FieldLabel>
            <ModePicker value={fields.mode} onChange={(mode) => set({ mode })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="folder-language">Preferred audio language</FieldLabel>
            <Input id="folder-language" value={fields.language} onChange={(event) => set({ language: event.target.value.toLowerCase().trim() })} className="max-w-24" maxLength={3} />
            <FieldDescription>A language code such as eng, fra or jpn. A file with no audio track in this language is reported.</FieldDescription>
          </Field>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button disabled={!ready || save.isPending} onClick={submit}>
            {adding ? "Add root folder" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function FolderRow({ folder, onEdit }: { folder: RootFolder; onEdit: () => void }) {
  useNow()
  const { data: profiles } = useQuery(profilesQuery)
  const rescan = useRescan()
  const remove = useRemoveRootFolder()
  const device = profiles?.find((profile) => profile.id === folder.profile)?.name ?? folder.profile
  const mode = modes.find((candidate) => candidate.id === folder.mode)?.name

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{folder.name}</p>
        <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">{folder.path}</p>
        <p className="mt-1 text-muted-foreground">
          {[folder.kind === "tv" ? "TV" : "Movies", device, mode, count(folder.files, "file"), folder.freeSpace !== undefined && `${bytes(folder.freeSpace)} free`]
            .filter(Boolean)
            .join(", ")}
        </p>
        <p className="text-muted-foreground">
          {folder.scan
            ? `Checking, ${folder.scan.done.toLocaleString()} of ${folder.scan.total.toLocaleString()}`
            : folder.scannedAt
              ? `Checked ${ago(folder.scannedAt)}`
              : "Not checked yet"}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger
            render={<Button variant="ghost" size="icon" aria-label={`Check ${folder.name} again`} disabled={!!folder.scan} onClick={() => rescan.mutate(folder.id)} />}
          >
            <ArrowsClockwiseIcon />
          </TooltipTrigger>
          <TooltipContent>Check again now</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`Edit ${folder.name}`} onClick={onEdit} />}>
            <PencilSimpleIcon />
          </TooltipTrigger>
          <TooltipContent>Edit</TooltipContent>
        </Tooltip>
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="ghost" size="icon" aria-label={`Remove ${folder.name}`} />}>
            <TrashIcon />
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {folder.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Doctarr stops checking this folder and forgets its issues. No file in it is touched, and anything in its Recycling Bin stays on disk.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove.mutate(folder.id)}>
                Remove root folder
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </li>
  )
}

function RecyclingBin() {
  const { data: settings } = useQuery(settingsQuery)
  const save = useSaveSettings()
  const [days, setDays] = useState<string>()
  if (!settings) return null
  const shown = days ?? String(settings.recycleDays)

  function commit() {
    const value = Number(shown)
    if (Number.isInteger(value) && value >= 1 && value <= 365 && value !== settings!.recycleDays) save.mutate({ recycleDays: value })
    setDays(undefined)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Fixing files</CardTitle>
        <CardDescription>How long an original is kept, and which files may be fixed.</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="recycle-days">Keep originals for</FieldLabel>
              <FieldDescription>After this many days in the Recycling Bin an original is deleted and its fix can't be undone.</FieldDescription>
            </FieldContent>
            <div className="flex shrink-0 items-center gap-2">
              <Input
                id="recycle-days"
                type="number"
                min={1}
                max={365}
                value={shown}
                onChange={(event) => setDays(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                className="w-16 text-right"
              />
              <span className="text-muted-foreground">days</span>
            </div>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="allow-hardlinks">Fix hardlinked files</FieldLabel>
              <FieldDescription>
                A hardlinked file is usually still being seeded by a torrent client. Fixing it breaks the link, so the library copy and the seeding copy both take
                up space. Off, these files are reported but left alone.
              </FieldDescription>
            </FieldContent>
            <Switch id="allow-hardlinks" checked={settings.allowHardlinks} onCheckedChange={(allowHardlinks) => save.mutate({ allowHardlinks })} />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}

function About() {
  const { data: status } = useQuery(statusQuery)
  if (!status) return null

  async function copyKey() {
    await navigator.clipboard.writeText(await apiKey())
    toast.success("API key copied")
  }

  const rows = [
    ["Version", status.version],
    ["ffmpeg", status.ffmpeg],
    ["mkvpropedit", status.mkvpropedit],
    ["Runs as", `user ${status.user}, group ${status.group}`],
    ["Waits before checking a new file", `${Math.round(status.settleSeconds / 60) || 1} min`],
    ["Started", ago(status.startedAt)],
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>About</CardTitle>
        <CardAction>
          <Button variant="outline" onClick={copyKey}>
            <CopyIcon data-icon="inline-start" />
            Copy API key
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mb-1 break-words sm:mb-0">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

export function Settings() {
  const { data: folders = [] } = useQuery(rootFoldersQuery)
  const [draft, setDraft] = useState<Draft>()

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Root folders</CardTitle>
          <CardDescription>The folders Doctarr checks, what they are checked against and whether files in them may be fixed.</CardDescription>
          <CardAction>
            <Button onClick={() => setDraft(blank)}>
              <PlusIcon data-icon="inline-start" />
              Add root folder
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <ul className="divide-y">
            {folders.map((folder) => (
              <FolderRow key={folder.id} folder={folder} onEdit={() => setDraft({ ...folder })} />
            ))}
          </ul>
        </CardContent>
      </Card>
      <RecyclingBin />
      <About />
      {draft && <FolderDialog draft={draft} taken={folders.map((folder) => folder.path)} onClose={() => setDraft(undefined)} />}
    </div>
  )
}
