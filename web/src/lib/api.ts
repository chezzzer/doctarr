// Everything is served under the URL base the server wrote into <base href>.
export const base = new URL(document.baseURI).pathname.replace(/\/$/, "")

let key: Promise<string> | undefined

export const apiKey = () =>
  (key ??= fetch(`${base}/initialize.json`)
    .then((response) => response.json())
    .then((data: { apiKey: string }) => data.apiKey))

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "X-Api-Key": await apiKey(), ...(body !== undefined && { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 204) return undefined as T
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new ApiError(data.message ?? response.statusText, response.status)
  return data as T
}
