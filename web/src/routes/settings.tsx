import { useQuery } from "@tanstack/react-query"
import type { Kind, Mode, RootFolder } from "@server/api/types.ts"
import { ArrowsClockwiseIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react"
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
          <DialogDescription>{adding ? "Checking starts as soon as it's added." : <code className="font-mono">{draft.path}</code>}</DialogDescription>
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
            <Input id="folder-name" value={fields.name} onChange={(event) => set({ name: event.target.value })} placeholder={adding ? "The folder's name if left empty" : undefined} />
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
            <FieldDescription>A code such as eng, fra or jpn. Files with no audio in it are reported.</FieldDescription>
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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-2 py-3 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,4fr)_auto]">
      <div className="min-w-0">
        <p className="font-medium">{folder.name}</p>
        <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">{folder.path}</p>
      </div>
      <div className="order-last col-span-2 flex gap-x-8 md:order-none md:col-span-2 md:grid md:grid-cols-subgrid">
        <div className="min-w-0 flex-1">
          <p className="truncate">{device}</p>
          <p className="truncate text-muted-foreground">{mode}</p>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate">
            {count(folder.files, "file")}
            {folder.freeSpace !== undefined && `, ${bytes(folder.freeSpace)} free`}
          </p>
          <p className="truncate text-muted-foreground">
            {folder.scan
              ? `Checking, ${folder.scan.done.toLocaleString()} of ${folder.scan.total.toLocaleString()}`
              : folder.scannedAt
                ? `Checked ${ago(folder.scannedAt)}`
                : "Not checked yet"}
          </p>
        </div>
      </div>
      <div className="-mr-2 flex shrink-0 items-center">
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
              <AlertDialogDescription>Checking stops and its issues are forgotten. No file is touched, and its Recycling Bin stays on disk.</AlertDialogDescription>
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

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="flex min-h-7 items-center justify-between gap-3 border-b pb-2">
        <h2 className="text-sm font-medium">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function Fixing() {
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
    <Section title="Fixing">
      <FieldGroup className="gap-0 divide-y border-b">
        <Field orientation="horizontal" className="py-3">
          <FieldContent>
            <FieldLabel htmlFor="recycle-days">Keep originals for</FieldLabel>
            <FieldDescription>After that the original is deleted and the fix can't be undone.</FieldDescription>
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
        <Field orientation="horizontal" className="py-3">
          <FieldContent>
            <FieldLabel htmlFor="allow-hardlinks">Fix hardlinked files</FieldLabel>
            <FieldDescription>Usually a file a torrent client is still seeding. Fixing it breaks the link, so it takes its space twice.</FieldDescription>
          </FieldContent>
          <Switch id="allow-hardlinks" checked={settings.allowHardlinks} onCheckedChange={(allowHardlinks) => save.mutate({ allowHardlinks })} />
        </Field>
      </FieldGroup>
    </Section>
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
    ["New files wait", `${Math.round(status.settleSeconds / 60) || 1} min before a check`],
    ["Started", ago(status.startedAt)],
  ]

  return (
    <Section
      title="About"
      action={
        <Button variant="outline" size="sm" onClick={copyKey}>
          Copy API key
        </Button>
      }
    >
      <dl className="divide-y border-b">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[8rem_1fr] gap-x-6 py-2 sm:grid-cols-[9rem_1fr]">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

export function Settings() {
  const { data: folders = [] } = useQuery(rootFoldersQuery)
  const [draft, setDraft] = useState<Draft>()

  return (
    <div className="flex max-w-3xl flex-col gap-10">
      <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
      <Section
        title="Root folders"
        action={
          <Button size="sm" onClick={() => setDraft(blank)}>
            Add root folder
          </Button>
        }
      >
        <ul className="divide-y border-b">
          {folders.map((folder) => (
            <FolderRow key={folder.id} folder={folder} onEdit={() => setDraft({ ...folder })} />
          ))}
        </ul>
      </Section>
      <Fixing />
      <About />
      {draft && <FolderDialog draft={draft} taken={folders.map((folder) => folder.path)} onClose={() => setDraft(undefined)} />}
    </div>
  )
}
