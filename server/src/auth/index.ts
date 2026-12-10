import { Database } from "bun:sqlite"
import { betterAuth } from "better-auth"
import { getMigrations } from "better-auth/db/migration"
import { z } from "zod"
import { setSetting, setting, type Db } from "../db/index.ts"

// The server puts the caller's address in this header itself, so a client can't choose the one it is rate limited by.
export const addressHeader = "x-doctarr-address"

const day = 86_400

export class BadCredentials extends Error {}

type Options = { path: string; secret: string; urlBase: string; warn?: (message: string) => void }

// One account, kept by Better Auth in its own tables (user, session, account, verification) in the app's database file.
// It gets a connection of its own, since it prepares statements its own way.
export async function createAuth({ path, secret, urlBase, warn }: Options) {
  const database = new Database(path, { create: true })
  database.run("pragma journal_mode = wal")
  database.run("pragma busy_timeout = 5000")

  const auth = betterAuth({
    database,
    secret,
    basePath: `${urlBase}/api/auth`,
    // No fixed address: the app is opened by IP, by name or through a proxy, so each request is judged against its own host.
    trustedOrigins: async (request) =>
      [request?.headers.get("host"), request?.headers.get("x-forwarded-host")].flatMap((host) => (host ? [`http://${host}`, `https://${host}`] : [])),
    // The account is made by the password command, never by a visitor.
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
    session: { expiresIn: 30 * day, updateAge: day },
    // A home server is usually reached over plain http, where a browser throws away a Secure cookie.
    // The server adds the flag itself when a request came in over https.
    // The origin checks are named outright because the library turns them off by itself when it thinks it is under test.
    advanced: {
      useSecureCookies: false,
      cookiePrefix: "doctarr",
      // Under a URL base the cookie stays with this app and is not sent to the others on the same host.
      defaultCookieAttributes: { path: urlBase || "/" },
      ipAddress: { ipAddressHeaders: [addressHeader] },
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    rateLimit: { enabled: true, window: 60, max: 300, customRules: { "/sign-in/email": { window: 60, max: 10 } } },
    telemetry: { enabled: false },
    logger: { level: "error", log: (_level, message) => warn?.(`Login: ${message}`) },
    // A refused request is answered and already logged above. Only a failure of the login itself is worth another line.
    onAPIError: {
      onError(error) {
        const refused = typeof error === "object" && error !== null && "statusCode" in error && Number(error.statusCode) < 500
        if (!refused) warn?.(`Login failed: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
  })

  await (await getMigrations(auth.options)).runMigrations()
  const { internalAdapter: users, password: passwords } = await auth.$context
  const first = async () => (await users.listUsers(1))[0]

  return {
    handler: auth.handler,

    // The account behind a request's cookie, if it carries a good one.
    async session(headers: Headers) {
      const found = await auth.api.getSession({ headers }).catch(() => null)
      return found ? { email: found.user.email } : undefined
    },

    // The account, or nothing while no password has been set.
    async account() {
      const user = await first()
      return user && { email: user.email }
    },

    // Sets the password, making the account if there is none yet, and signs it out everywhere.
    async setPassword({ email, password }: { email?: string; password: string }) {
      if (password.length < 8 || password.length > 128) throw new BadCredentials("A password is 8 to 128 characters long")
      const address = email === undefined ? undefined : z.email().safeParse(email.trim().toLowerCase())
      if (address && !address.success) throw new BadCredentials("That is not an email address")
      const hash = await passwords.hash(password)
      const existing = await first()
      if (!existing) {
        if (!address) throw new BadCredentials("An email address is needed to make the account")
        const user = await users.createUser({ email: address.data, name: "Admin", emailVerified: true }, { method: "admin" })
        await users.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash })
        return { email: user.email, created: true }
      }
      if (address && address.data !== existing.email) await users.updateUser(existing.id, { email: address.data })
      if (await users.findCredentialAccount(existing.id)) await users.updatePassword(existing.id, hash)
      else await users.linkAccount({ userId: existing.id, providerId: "credential", accountId: existing.id, password: hash })
      await users.deleteUserSessions(existing.id)
      return { email: address?.data ?? existing.email, created: false }
    },

    async setEmail(email: string) {
      const address = z.email().safeParse(email.trim().toLowerCase())
      if (!address.success) throw new BadCredentials("That is not an email address")
      const existing = await first()
      if (!existing) throw new BadCredentials("There is no account yet")
      await users.updateUser(existing.id, { email: address.data })
      return { email: address.data }
    },

    close: () => database.close(),
  }
}

export type Auth = Awaited<ReturnType<typeof createAuth>>

// The secret that signs session cookies is made once and kept with the other settings.
export function openAuth(db: Db, path: string, urlBase: string, warn?: (message: string) => void) {
  if (!setting<string | undefined>(db, "authSecret", undefined)) {
    setSetting(db, "authSecret", Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))
  }
  return createAuth({ path, secret: setting(db, "authSecret", ""), urlBase, warn })
}
