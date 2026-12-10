import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Wordmark } from "@/components/app-shell"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { auth } from "@/lib/auth"
import { initQuery } from "@/lib/queries"

const passwordCommand = "docker exec -it doctarr doctarr password"

function Command() {
  return <pre className="rounded-md border bg-muted/50 px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap select-all">{passwordCommand}</pre>
}

// Shown until a password exists. The account is made from the machine the app runs on, never from this page.
function FirstPassword() {
  // The page moves on by itself once the command has been run.
  useQuery({ ...initQuery, refetchInterval: 3000 })
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Set a password</h1>
        <p className="mt-1 text-muted-foreground">Run this on the machine Doctarr runs on. It asks for your email and a password.</p>
      </div>
      <Command />
      <p className="text-muted-foreground">This page moves on when it's done.</p>
    </>
  )
}

function SignIn() {
  const client = useQueryClient()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setProblem(undefined)
    const { error } = await auth.signIn.email({ email, password })
    if (!error) return client.invalidateQueries()
    setBusy(false)
    if (error.status === 429) setProblem("Too many tries. Wait a minute, then try again.")
    else if (error.status === 401) setProblem("That email or password is wrong.")
    else if (error.status === 403) setProblem("The server doesn't know this address. If Doctarr is behind a proxy, set it to pass the Host header on.")
    else setProblem(error.message || "Couldn't sign in.")
  }

  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">Sign in</h1>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input id="email" type="email" autoComplete="username" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
        </Field>
        {problem && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
        <Button type="submit" size="lg" disabled={busy}>
          Sign in
        </Button>
      </form>
      {forgot ? (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground">Run this on the machine Doctarr runs on to set a new one.</p>
          <Command />
        </div>
      ) : (
        <Button variant="link" className="self-start px-0" onClick={() => setForgot(true)}>
          Forgot your password?
        </Button>
      )}
    </>
  )
}

export function Login({ account }: { account: boolean }) {
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <Wordmark />
      {account ? <SignIn /> : <FirstPassword />}
    </main>
  )
}
