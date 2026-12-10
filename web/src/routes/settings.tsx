import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { Kind, Mode, RootFolder } from "@server/api/types.ts"
import { ArrowsClockwiseIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { toast } from "sonner"
import { AutomaticSection } from "@/components/automatic"
import { Connections } from "@/components/connections"
import { Notifications } from "@/components/notifications"
import { FolderBrowser } from "@/components/folder-browser"
import { KindToggle } from "@/components/kind-toggle"
import { ModePicker, ProfilePicker, modes } from "@/components/pickers"
import { Section } from "@/components/section"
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
import { api } from "@/lib/api"
import { auth } from "@/lib/auth"
import { copy } from "@/lib/copy"
import { ago, bytes, count } from "@/lib/format"
import { useNow } from "@/lib/now"
import {
  accountQuery,
  initQuery,
  profilesQuery,
  rootFoldersQuery,
  settingsQuery,
  statusQuery,
  useRemoveRootFolder,
  useRescan,
  useSaveEmail,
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

// A number of days that saves when the field is left.
function DaysField({ id, label, description, value, least, onSave }: { id: string; label: string; description: string; value: number; least: number; onSave: (days: number) => void }) {
  const [typed, setTyped] = useState<string>()
  const shown = typed ?? String(value)

  function commit() {
    const days = Number(shown)
    if (shown.trim() !== "" && Number.isInteger(days) && days >= least && days <= 365 && days !== value) onSave(days)
    setTyped(undefined)
  }

  return (
    <Field orientation="horizontal" className="py-3">
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>{description}</FieldDescription>
      </FieldContent>
      <div className="flex shrink-0 items-center gap-2">
        <Input
          id={id}
          type="number"
          min={least}
          max={365}
          value={shown}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
          className="w-16 text-right"
        />
        <span className="text-muted-foreground">days</span>
      </div>
    </Field>
  )
}

function Fixing() {
  const { data: settings } = useQuery(settingsQuery)
  const save = useSaveSettings()
  if (!settings) return null

  return (
    <Section title="Fixing">
      <FieldGroup className="gap-0 divide-y border-b">
        <DaysField
          id="recycle-days"
          label="Keep originals for"
          description="After that the original is deleted and the fix can't be undone."
          value={settings.recycleDays}
          least={1}
          onSave={(recycleDays) => save.mutate({ recycleDays })}
        />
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

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setProblem(undefined)
    const { error } = await auth.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true })
    setBusy(false)
    if (error) return setProblem(error.code === "INVALID_PASSWORD" ? "The current password is wrong." : error.message || "Couldn't change it.")
    toast.success("Password changed. Other browsers were signed out.")
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="current-password">Current password</FieldLabel>
              <Input id="current-password" type="password" autoComplete="current-password" required value={current} onChange={(event) => setCurrent(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-password">New password</FieldLabel>
              <Input id="new-password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={next} onChange={(event) => setNext(event.target.value)} />
              <FieldDescription>At least 8 characters.</FieldDescription>
            </Field>
            {problem && (
              <p role="alert" className="text-destructive">
                {problem}
              </p>
            )}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={busy}>
              Change password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function UntrackedSettings() {
  const { data: settings } = useQuery(settingsQuery)
  const { data: folders } = useQuery(rootFoldersQuery)
  const save = useSaveSettings()
  const [adding, setAdding] = useState(false)
  if (!settings) return null
  const downloads = settings.downloadFolders

  return (
    <Section
      title="Untracked files"
      action={
        <Button variant="outline" onClick={() => setAdding(true)}>
          Add a download folder
        </Button>
      }
    >
      <FieldGroup className="gap-0 divide-y border-b">
        <DaysField
          id="untracked-days"
          label="Leave new files alone for"
          description="A file that changed more recently isn't listed. It may still be on its way into the library."
          value={settings.untrackedDays}
          least={0}
          onSave={(untrackedDays) => save.mutate({ untrackedDays })}
        />
        <Field className="py-3">
          <FieldContent>
            <FieldLabel>Download folders</FieldLabel>
            <FieldDescription>Downloads left behind in these are listed as untracked.</FieldDescription>
          </FieldContent>
          {downloads.length > 0 && (
            <ul className="flex flex-col">
              {downloads.map((path) => (
                <li key={path} className="flex items-center justify-between gap-3 py-1">
                  <code className="min-w-0 truncate font-mono text-[0.6875rem]">{path}</code>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Stop looking in ${path}`}
                          disabled={save.isPending}
                          onClick={() => save.mutate({ downloadFolders: downloads.filter((other) => other !== path) })}
                        />
                      }
                    >
                      <TrashIcon />
                    </TooltipTrigger>
                    <TooltipContent>Stop looking in it</TooltipContent>
                  </Tooltip>
                </li>
              ))}
            </ul>
          )}
        </Field>
      </FieldGroup>
      {adding && (
        <Dialog open onOpenChange={(open) => !open && setAdding(false)}>
          <DialogContent className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>Add a download folder</DialogTitle>
              <DialogDescription>Pick the folder finished downloads land in.</DialogDescription>
            </DialogHeader>
            <FolderBrowser
              taken={[...(folders ?? []).map((folder) => folder.path), ...downloads]}
              onPick={(path) => save.mutate({ downloadFolders: [...downloads, path] }, { onSuccess: () => setAdding(false) })}
            />
          </DialogContent>
        </Dialog>
      )}
    </Section>
  )
}

// Hidden when the login is turned off for this install.
function AccountSection() {
  const client = useQueryClient()
  const { data: init } = useQuery(initQuery)
  const { data: account } = useQuery({ ...accountQuery, enabled: !!init?.login })
  const save = useSaveEmail()
  const [email, setEmail] = useState<string>()
  const [changing, setChanging] = useState(false)
  if (!init?.login || !account) return null

  function commit() {
    const value = email?.trim()
    if (value && value !== account!.email) save.mutate(value)
    setEmail(undefined)
  }

  async function signOut() {
    await auth.signOut()
    await client.invalidateQueries({ queryKey: initQuery.queryKey })
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== initQuery.queryKey[0] })
  }

  return (
    <Section
      title="Account"
      action={
        <Button variant="outline" size="sm" onClick={signOut}>
          Sign out
        </Button>
      }
    >
      <FieldGroup className="gap-0 divide-y border-b">
        <Field orientation="horizontal" className="py-3">
          <FieldContent>
            <FieldLabel htmlFor="account-email">Email</FieldLabel>
          </FieldContent>
          <Input
            id="account-email"
            type="email"
            autoComplete="username"
            value={email ?? account.email}
            onChange={(event) => setEmail(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
            className="w-64 max-w-full"
          />
        </Field>
        <Field orientation="horizontal" className="py-3">
          <FieldContent>
            <FieldLabel>Password</FieldLabel>
            <FieldDescription>
              Forgotten it? Run <code className="font-mono">doctarr password</code> in the container.
            </FieldDescription>
          </FieldContent>
          <Button variant="outline" onClick={() => setChanging(true)}>
            Change password
          </Button>
        </Field>
      </FieldGroup>
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </Section>
  )
}

function About() {
  const { data: status } = useQuery(statusQuery)
  if (!status) return null

  async function copyKey() {
    try {
      await copy((await api<{ apiKey: string }>("/system/apikey")).apiKey)
      toast.success("API key copied")
    } catch (error) {
      toast.error((error as Error).message)
    }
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
      <Connections onAddFolder={(path, kind) => setDraft({ ...blank, path, kind })} />
      <Fixing />
      <AutomaticSection />
      <UntrackedSettings />
      <Notifications />
      <AccountSection />
      <About />
      {draft && <FolderDialog draft={draft} taken={folders.map((folder) => folder.path)} onClose={() => setDraft(undefined)} />}
    </div>
  )
}
