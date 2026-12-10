import { useQuery } from "@tanstack/react-query"
import type { Connection, ConnectionCheck, ConnectionFolder, ConnectionKind, Kind } from "@server/api/types.ts"
import { ArrowsClockwiseIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react"
import { useState } from "react"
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { count } from "@/lib/format"
import { connectionCheckQuery, connectionsQuery, useAskAgain, useRemoveConnection, useSaveConnection, useTestConnection } from "@/lib/queries"

type Draft = { id?: number; kind: ConnectionKind; name: string; url: string; key: string }
type AddFolder = (path: string, kind: Kind) => void

const apps: Record<ConnectionKind, { name: string; title: string; holds: Kind; address: string }> = {
  radarr: { name: "Radarr", title: "movie", holds: "movies", address: "http://radarr:7878" },
  sonarr: { name: "Sonarr", title: "show", holds: "tv", address: "http://sonarr:8989" },
}

const blank: Draft = { kind: "radarr", name: "", url: "", key: "" }
const tracks = (kind: ConnectionKind, check: ConnectionCheck) => `${count(check.titles, apps[kind].title)}, ${count(check.files, "file")}`

// Where each of the other app's folders is in this container. Each one is a row of the grid it is put in.
function Folders({ kind, folders, onAdd, className }: { kind: ConnectionKind; folders: ConnectionFolder[]; onAdd?: AddFolder; className: string }) {
  return (
    <>
      {folders.map((folder) => (
        <div key={folder.remote} className={className}>
          <code className="truncate font-mono text-[0.6875rem] leading-5 text-muted-foreground">{folder.remote}</code>
          <p className="min-w-0 text-muted-foreground md:col-span-2">
            {folder.local ? (
              <>
                Here at <code className="font-mono text-[0.6875rem] break-all text-foreground">{folder.local}</code>
                {folder.rootFolderId === undefined && onAdd && (
                  <Button variant="link" size="sm" className="ml-2 h-auto p-0" onClick={() => onAdd(folder.local!, apps[kind].holds)}>
                    Add as a root folder
                  </Button>
                )}
              </>
            ) : folder.tracked ? (
              "Not found in this container. Mount the folder into Doctarr to compare it."
            ) : (
              "Holds no files yet, so it can't be matched to a folder here."
            )}
          </p>
        </div>
      ))}
    </>
  )
}

// Adds a connection, or edits one. An edit that leaves the key empty keeps the saved one.
function ConnectionDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const [fields, setFields] = useState(draft)
  const test = useTestConnection()
  const save = useSaveConnection()
  const adding = draft.id === undefined
  const app = apps[fields.kind]
  const ready = fields.url.trim() !== "" && (!adding || fields.key.trim() !== "")
  const problem = save.error ?? test.error

  function set(changes: Partial<Draft>) {
    setFields((current) => ({ ...current, ...changes }))
    test.reset()
    save.reset()
  }

  const sent = () => ({ id: fields.id, kind: fields.kind, name: fields.name.trim() || undefined, url: fields.url.trim(), key: fields.key.trim() || undefined })

  function submit(event: React.FormEvent) {
    event.preventDefault()
    save.mutate(sent(), { onSuccess: onClose })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{adding ? "Add a connection" : `Edit ${draft.name}`}</DialogTitle>
            <DialogDescription>Doctarr asks which files it keeps track of. Nothing is changed there.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            {adding && (
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel>App</FieldLabel>
                </FieldContent>
                <ToggleGroup variant="outline" size="sm" spacing={0} value={[fields.kind]} onValueChange={(next) => next[0] && set({ kind: next[0] as ConnectionKind })} aria-label="App">
                  <ToggleGroupItem value="radarr">Radarr</ToggleGroupItem>
                  <ToggleGroupItem value="sonarr">Sonarr</ToggleGroupItem>
                </ToggleGroup>
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor="connection-url">Address</FieldLabel>
              <Input id="connection-url" required value={fields.url} onChange={(event) => set({ url: event.target.value })} placeholder={app.address} autoComplete="off" spellCheck={false} />
            </Field>
            <Field>
              <FieldLabel htmlFor="connection-key">API key</FieldLabel>
              <Input
                id="connection-key"
                type="password"
                required={adding}
                value={fields.key}
                onChange={(event) => set({ key: event.target.value })}
                placeholder={adding ? undefined : "Leave empty to keep the saved key"}
                autoComplete="off"
                className="font-mono"
              />
              <FieldDescription>In {app.name}, under Settings, General.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="connection-name">Name</FieldLabel>
              <Input id="connection-name" value={fields.name} onChange={(event) => set({ name: event.target.value })} placeholder={adding ? app.name : undefined} maxLength={60} />
            </Field>
            {problem && (
              <p role="alert" className="text-destructive">
                {problem.message}
              </p>
            )}
            {test.data && (
              <div className="flex flex-col gap-2 border-t pt-3">
                <p>
                  {test.data.app} {test.data.version} answered. It tracks {tracks(fields.kind, test.data)}.
                </p>
                <Folders kind={fields.kind} folders={test.data.folders} className="flex flex-col" />
              </div>
            )}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button type="button" variant="outline" disabled={!ready || test.isPending} onClick={() => test.mutate(sent())}>
              {test.isPending ? "Testing" : "Test"}
            </Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {adding ? "Add connection" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ConnectionRow({ connection, onEdit, onAddFolder }: { connection: Connection; onEdit: () => void; onAddFolder: AddFolder }) {
  const check = useQuery(connectionCheckQuery(connection.id))
  const again = useAskAgain()
  const remove = useRemoveConnection()
  const asking = check.isPending || again.isPending

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-2 py-3 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,4fr)_auto]">
        <div className="min-w-0">
          <p className="font-medium">{connection.name}</p>
          <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">{connection.url}</p>
        </div>
        <div className="order-3 col-span-2 min-w-0 md:order-none">
          {check.data ? (
            <>
              <p className="truncate">
                {check.data.app} {check.data.version}
              </p>
              <p className="truncate text-muted-foreground">{tracks(connection.kind, check.data)}</p>
            </>
          ) : check.error ? (
            <p role="alert" className="text-destructive">
              {check.error.message}
            </p>
          ) : (
            <p className="text-muted-foreground">Asking {connection.name}</p>
          )}
        </div>
        <div className="order-2 -mr-2 flex shrink-0 items-center md:order-none">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Ask ${connection.name} again`}
                  disabled={asking}
                  onClick={() => again.mutate(connection.id, { onError: () => check.refetch() })}
                />
              }
            >
              <ArrowsClockwiseIcon />
            </TooltipTrigger>
            <TooltipContent>Ask again now</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`Edit ${connection.name}`} onClick={onEdit} />}>
              <PencilSimpleIcon />
            </TooltipTrigger>
            <TooltipContent>Edit</TooltipContent>
          </Tooltip>
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="ghost" size="icon" aria-label={`Remove ${connection.name}`} />}>
              <TrashIcon />
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove {connection.name}?</AlertDialogTitle>
                <AlertDialogDescription>Doctarr stops asking it and forgets its API key. Nothing changes in {apps[connection.kind].name}.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => remove.mutate(connection.id)}>
                  Remove connection
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      {check.data && <Folders kind={connection.kind} folders={check.data.folders} onAdd={onAddFolder} className="order-4 col-span-full md:grid md:grid-cols-subgrid" />}
    </li>
  )
}

export function Connections({ onAddFolder }: { onAddFolder: AddFolder }) {
  const { data: connections = [] } = useQuery(connectionsQuery)
  const [draft, setDraft] = useState<Draft>()

  return (
    <Section
      title="Connections"
      action={
        <Button size="sm" variant="outline" onClick={() => setDraft(blank)}>
          Add connection
        </Button>
      }
    >
      {connections.length ? (
        <ul className="divide-y border-b">
          {connections.map((connection) => (
            <ConnectionRow key={connection.id} connection={connection} onEdit={() => setDraft({ ...connection, key: "" })} onAddFolder={onAddFolder} />
          ))}
        </ul>
      ) : (
        <p className="border-b py-3 text-muted-foreground">Connect Radarr or Sonarr to find files in your library that they don't know about.</p>
      )}
      {draft && <ConnectionDialog draft={draft} onClose={() => setDraft(undefined)} />}
    </Section>
  )
}
