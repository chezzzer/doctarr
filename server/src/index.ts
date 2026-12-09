import { createApp } from "./app.ts"
import { loadConfig } from "./config.ts"

const config = loadConfig()
const doctarr = await createApp(config)
await doctarr.start()
doctarr.app.log.info(`Doctarr ${config.version} is listening on port ${config.port}${config.urlBase}`)

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await doctarr.stop()
    process.exit(0)
  })
}
