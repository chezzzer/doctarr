import type { Initialize } from "@server/api/types.ts"

// Everything is served under the URL base the server wrote into <base href>.
export const base = new URL(document.baseURI).pathname.replace(/\/$/, "")

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// Told when the server stops taking this browser's session, so the app can ask for the password again.
let listener = () => {}
export const onSessionLost = (next: () => void) => void (listener = next)
export const sessionLost = () => listener()

// What the app needs before anyone has signed in: whether there is a login, and whether this browser is through it.
export async function initialize() {
  const response = await fetch(`${base}/initialize.json`)
  if (!response.ok) throw new ApiError(response.statusText, response.status)
  return (await response.json()) as Initialize
}

// The browser sends its session cookie by itself, so no key is kept in the page.
export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 204) return undefined as T
  if (response.status === 401) sessionLost()
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new ApiError(data.message ?? response.statusText, response.status)
  return data as T
}
