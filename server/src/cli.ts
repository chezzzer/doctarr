// Commands run inside the container, next to the app: `doctarr password`.
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { isCancel, password as askPassword, text as askText } from "@clack/prompts"
import { BadCredentials, openAuth } from "./auth/index.ts"
import { loadConfig } from "./config.ts"
import { openDb } from "./db/index.ts"

const usage = `Usage: doctarr password [options]

Sets the password for the dashboard. The first time, it also makes the account.
Every browser that was signed in is signed out.

  --email <address>   The account's email address. Asked for when the account is made.
  --generate          Make a random password and print it.
  --stdin             Read the password from standard input, for scripts.
`

// An answer typed at the terminal. Ctrl+C stops the command without changing anything.
async function answer(prompt: Promise<string | symbol>) {
  if (!process.stdin.isTTY) throw new BadCredentials("There is no terminal to ask on. Run it with docker exec -it, or use --stdin or --generate")
  const given = await prompt
  if (isCancel(given)) process.exit(130)
  return String(given).trim()
}

async function password(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { email: { type: "string" }, generate: { type: "boolean" }, stdin: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  })
  if (values.help) return console.log(usage)

  const config = loadConfig()
  await mkdir(config.configDir, { recursive: true })
  const path = join(config.configDir, "doctarr.db")
  const db = openDb(path)
  const auth = await openAuth(db, path, config.urlBase)
  try {
    const account = await auth.account()
    const typed = !values.stdin && !values.generate
    const email = values.email ?? (account || !typed ? undefined : await answer(askText({ message: "Email" })))
    if (!account && !email) throw new BadCredentials("There is no account yet. Give its email address with --email")

    let chosen: string
    if (values.generate) chosen = Buffer.from(crypto.getRandomValues(new Uint8Array(15))).toString("base64url")
    else if (values.stdin) chosen = (await Bun.stdin.text()).replace(/\r?\n$/, "")
    else {
      chosen = await answer(askPassword({ message: account ? `New password for ${account.email}` : "Password" }))
      if ((await answer(askPassword({ message: "Again" }))) !== chosen) throw new BadCredentials("The two passwords are not the same")
    }

    const result = await auth.setPassword({ email, password: chosen })
    console.log(result.created ? `Made the account ${result.email}.` : `Changed the password for ${result.email}. Every browser was signed out.`)
    if (values.generate) console.log(`Password: ${chosen}`)
  } finally {
    auth.close()
    db.close()
  }
}

const [command, ...rest] = process.argv.slice(2)
try {
  if (command === "password") await password(rest)
  else {
    console.log(usage)
    process.exitCode = command === undefined || command === "help" || command === "--help" ? 0 : 2
  }
} catch (error) {
  if (!(error instanceof BadCredentials) && (error as { code?: string }).code !== "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw error
  console.error((error as Error).message)
  process.exitCode = 1
}
