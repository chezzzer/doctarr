// Exits 0 when the server answers /ping. Run by the container's health check.
import { loadConfig } from "./config.ts"

const { port, urlBase } = loadConfig()
const ok = await fetch(`http://127.0.0.1:${port}${urlBase}/ping`, { signal: AbortSignal.timeout(4000) }).then(
  (response) => response.ok,
  () => false,
)
process.exit(ok ? 0 : 1)
