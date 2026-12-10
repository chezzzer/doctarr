import { createAuthClient } from "better-auth/react"
import { base } from "@/lib/api"

export const auth = createAuthClient({ baseURL: `${location.origin}${base}/api/auth` })
