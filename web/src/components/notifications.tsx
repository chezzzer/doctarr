import { useQuery } from "@tanstack/react-query"
import type { Notifier, NotifierService, NotifyEvent } from "@server/api/types.ts"
import { PaperPlaneTiltIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { toast } from "sonner"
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
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ago } from "@/lib/format"
import { useNow } from "@/lib/now"
import { accountQuery, initQuery, notifiersQuery, useRemoveNotifier, useSaveNotifier, useTestNotifier } from "@/lib/queries"

type Draft = { id?: number; name: string; service: NotifierService; fields: Record<string, string>; events: NotifyEvent[]; enabled: boolean; secrets: string[] }
type Asked = {
  name: string
  label: string
  secret?: boolean
  placeholder?: string
  help?: React.ReactNode
  mono?: boolean
  optional?: boolean
  // Shares its row with the field next to it.
  half?: boolean
  choices?: { value: string; label: string }[]
}

const docs = "https://shoutrrr.nickfedor.com/services/overview/"

const services: Record<NotifierService, { name: string; fields: Asked[] }> = {
  email: {
    name: "Email",
    fields: [
      { name: "host", label: "Mail server", placeholder: "smtp.example.com", mono: true, half: true },
      { name: "port", label: "Port", placeholder: "587", mono: true, half: true },
      {
        name: "encryption",
        label: "Encryption",
        choices: [
          { value: "auto", label: "Automatic" },
          { value: "starttls", label: "STARTTLS" },
          { value: "tls", label: "TLS" },
          { value: "none", label: "None" },
        ],
      },
      { name: "username", label: "Username", optional: true, half: true },
      { name: "password", label: "Password", secret: true, optional: true, half: true },
      { name: "from", label: "From", placeholder: "doctarr@example.com", half: true },
      { name: "to", label: "To", placeholder: "Separate several with commas", half: true },
    ],
  },
  discord: {
    name: "Discord",
    fields: [{ name: "webhook", label: "Webhook address", secret: true, mono: true, help: "In Discord: Edit Channel, Integrations, Webhooks, Copy Webhook URL." }],
  },
  ntfy: {
    name: "ntfy",
    fields: [
      { name: "server", label: "Server", placeholder: "https://ntfy.sh", mono: true, half: true },
      { name: "topic", label: "Topic", mono: true, half: true },
      { name: "token", label: "Access token", secret: true, optional: true, help: "Only for a topic that is protected." },
    ],
  },
  webhook: {
    name: "Webhook",
    fields: [{ name: "url", label: "Address", secret: true, mono: true, placeholder: "https://", help: 'It gets a POST with JSON: { "title": "...", "message": "..." }' }],
  },
  other: {
    name: "Other",
    fields: [
      {
        name: "url",
        label: "Shoutrrr address",
        secret: true,
        mono: true,
        placeholder: "telegram://token@telegram?chats=@channel",
        help: (
          <>
            Gotify, Telegram, Slack, Pushover, Matrix, Teams and more. Each one's address is in the{" "}
            <a href={docs} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              Shoutrrr docs
            </a>
            .
          </>
        ),
      },
    ],
  },
}

const events: { id: NotifyEvent; label: string }[] = [
  { id: "problems", label: "New problems" },
  { id: "fixed", label: "Fixed files" },
  { id: "failed", label: "Failed fixes" },
  { id: "warnings", label: "Warnings" },
]

const every = events.map((event) => event.id)
const starting: Record<NotifierService, Record<string, string>> = {
  email: { host: "", port: "587", encryption: "auto", username: "", password: "", from: "", to: "" },
  discord: { webhook: "" },
  ntfy: { server: "https://ntfy.sh", topic: "", token: "" },
  webhook: { url: "" },
  other: { url: "" },
}

// Adds somewhere to send notifications, or edits one. A secret left empty keeps the saved one.
function NotifierDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const [state, setState] = useState(draft)
  const test = useTestNotifier()
  const save = useSaveNotifier()
  const adding = draft.id === undefined
  const service = services[state.service]
  const problem = save.error ?? test.error
  const saved = (field: Asked) => !!field.secret && state.service === draft.service && draft.secrets.includes(field.name)
  const ready = state.events.length > 0 && service.fields.every((field) => field.optional || saved(field) || (state.fields[field.name] ?? "").trim() !== "")

  function set(changes: Partial<Draft>) {
    setState((current) => ({ ...current, ...changes }))
    test.reset()
    save.reset()
  }

  const sent = () => ({ id: state.id, name: state.name.trim() || undefined, service: state.service, fields: state.fields, events: state.events, enabled: state.enabled })

  function submit(event: React.FormEvent) {
    event.preventDefault()
    save.mutate(sent(), { onSuccess: onClose })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{adding ? "Add a notification" : `Edit ${draft.name}`}</DialogTitle>
            <DialogDescription>One message after a scan or a run of fixes, not one for each file.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="grid grid-cols-2 gap-x-3">
            <Field className="col-span-full">
              <FieldLabel>Send to</FieldLabel>
              <ToggleGroup
                variant="outline"
                size="sm"
                spacing={0}
                value={[state.service]}
                onValueChange={(next) => next[0] && set({ service: next[0] as NotifierService, fields: next[0] === draft.service ? draft.fields : starting[next[0] as NotifierService] })}
                aria-label="Send to"
                className="flex-wrap"
              >
                {Object.entries(services).map(([id, { name }]) => (
                  <ToggleGroupItem key={id} value={id}>
                    {name}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            {service.fields.map((field) => {
              const id = `notifier-${field.name}`
              const value = state.fields[field.name] ?? ""
              const change = (next: string) => set({ fields: { ...state.fields, [field.name]: next } })
              return (
                <Field key={`${state.service}-${field.name}`} className={field.half ? "col-span-full sm:col-span-1" : "col-span-full"}>
                  <FieldLabel htmlFor={field.choices ? undefined : id}>{field.label}</FieldLabel>
                  {field.choices ? (
                    <ToggleGroup variant="outline" size="sm" spacing={0} value={[value]} onValueChange={(next) => next[0] && change(next[0])} aria-label={field.label} className="flex-wrap">
                      {field.choices.map((choice) => (
                        <ToggleGroupItem key={choice.value} value={choice.value}>
                          {choice.label}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  ) : (
                    <Input
                      id={id}
                      type={field.secret ? "password" : "text"}
                      value={value}
                      onChange={(event) => change(event.target.value)}
                      placeholder={saved(field) ? "Leave empty to keep what is saved" : field.placeholder}
                      autoComplete="off"
                      spellCheck={false}
                      className={field.mono ? "font-mono" : undefined}
                    />
                  )}
                  {field.help && <FieldDescription>{field.help}</FieldDescription>}
                </Field>
              )
            })}
            <Field className="col-span-full">
              <FieldLabel>Tell me about</FieldLabel>
              <div className="grid grid-cols-2 gap-2">
                {events.map((event) => (
                  <label key={event.id} className="flex items-center gap-2.5">
                    <Checkbox
                      checked={state.events.includes(event.id)}
                      onCheckedChange={(on) => set({ events: on ? every.filter((id) => id === event.id || state.events.includes(id)) : state.events.filter((id) => id !== event.id) })}
                    />
                    {event.label}
                  </label>
                ))}
              </div>
            </Field>
            <Field className="col-span-full">
              <FieldLabel htmlFor="notifier-name">Name</FieldLabel>
              <Input id="notifier-name" value={state.name} onChange={(event) => set({ name: event.target.value })} placeholder={adding ? service.name : undefined} maxLength={80} />
            </Field>
            {problem && (
              <p role="alert" className="col-span-full break-words text-destructive">
                {problem.message}
              </p>
            )}
            {test.isSuccess && <p className="col-span-full">The test message was sent. Check that it arrived.</p>}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button type="button" variant="outline" disabled={!ready || test.isPending} onClick={() => test.mutate({ id: state.id, service: state.service, fields: state.fields })}>
              {test.isPending ? "Sending" : "Send a test"}
            </Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {adding ? "Add notification" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function NotifierRow({ notifier, onEdit }: { notifier: Notifier; onEdit: () => void }) {
  useNow()
  const test = useTestNotifier()
  const save = useSaveNotifier()
  const remove = useRemoveNotifier()
  const told = notifier.events.length === events.length ? "Everything" : events.filter((event) => notifier.events.includes(event.id)).map((event) => event.label).join(", ")
  // Where it goes, as far as that isn't a secret.
  const kind = services[notifier.service].name
  const where = notifier.service === "email" ? `${kind} to ${notifier.fields.to}` : notifier.service === "ntfy" ? `${kind} topic ${notifier.fields.topic}` : kind

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-2 py-3 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,4fr)_auto]">
      <div className="min-w-0">
        <p className="font-medium">{notifier.name}</p>
        {where !== notifier.name && <p className="truncate text-muted-foreground">{where}</p>}
      </div>
      <div className="order-3 col-span-2 min-w-0 md:order-none md:col-span-1">
        <p className="truncate">{told}</p>
      </div>
      <div className="order-4 col-span-2 min-w-0 md:order-none md:col-span-1">
        {notifier.lastError ? (
          <p role="alert" title={notifier.lastError} className="line-clamp-3 break-words text-destructive">
            {notifier.lastError}
          </p>
        ) : (
          <p className="truncate text-muted-foreground">{!notifier.enabled ? "Turned off" : notifier.lastAt ? `Last sent ${ago(notifier.lastAt)}` : "Nothing sent yet"}</p>
        )}
      </div>
      <div className="order-2 -mr-2 flex shrink-0 items-center gap-1 md:order-none">
        <Switch
          aria-label={`Send to ${notifier.name}`}
          checked={notifier.enabled}
          disabled={save.isPending}
          onCheckedChange={(enabled) => save.mutate({ id: notifier.id, enabled }, { onError: (error) => toast.error(error.message) })}
          className="mr-2"
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Send a test to ${notifier.name}`}
                disabled={test.isPending}
                onClick={() => test.mutate({ id: notifier.id }, { onSuccess: () => toast.success(`Test sent to ${notifier.name}`), onError: (error) => toast.error(error.message) })}
              />
            }
          >
            <PaperPlaneTiltIcon />
          </TooltipTrigger>
          <TooltipContent>Send a test</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`Edit ${notifier.name}`} onClick={onEdit} />}>
            <PencilSimpleIcon />
          </TooltipTrigger>
          <TooltipContent>Edit</TooltipContent>
        </Tooltip>
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="ghost" size="icon" aria-label={`Remove ${notifier.name}`} />}>
            <TrashIcon />
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {notifier.name}?</AlertDialogTitle>
              <AlertDialogDescription>Doctarr stops sending to it and forgets its details.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove.mutate(notifier.id)}>
                Remove notification
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </li>
  )
}

export function Notifications() {
  const { data: notifiers = [] } = useQuery(notifiersQuery)
  const { data: init } = useQuery(initQuery)
  const { data: account } = useQuery({ ...accountQuery, enabled: !!init?.login })
  const [draft, setDraft] = useState<Draft>()
  // A new email notification starts out addressed to the account's own email.
  const blank: Draft = { name: "", service: "email", fields: { ...starting.email, to: account?.email ?? "" }, events: every, enabled: true, secrets: [] }

  return (
    <Section
      title="Notifications"
      action={
        <Button size="sm" variant="outline" onClick={() => setDraft(blank)}>
          Add notification
        </Button>
      }
    >
      {notifiers.length ? (
        <ul className="divide-y border-b">
          {notifiers.map((notifier) => (
            <NotifierRow key={notifier.id} notifier={notifier} onEdit={() => setDraft({ ...notifier, fields: { ...starting[notifier.service], ...notifier.fields } })} />
          ))}
        </ul>
      ) : (
        <p className="border-b py-3 text-muted-foreground">Get an email or a message when a scan finds something, or a fix finishes or fails.</p>
      )}
      {draft && <NotifierDialog draft={draft} onClose={() => setDraft(undefined)} />}
    </Section>
  )
}
