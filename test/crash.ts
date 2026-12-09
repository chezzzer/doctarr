// Runs one fix and kills its own process at the given step, the way a container kill would.
import { openDb } from "../server/src/db/index.ts"
import { runFix } from "../server/src/pipeline/index.ts"

const [dbPath, id, root, path, plan, at] = process.argv.slice(2)

await runFix(
  openDb(dbPath!),
  { id: Number(id), root: root!, path: path!, plan: JSON.parse(plan!) },
  {
    settleMs: 60_000,
    allowHardlinks: false,
    threads: 2,
    onStep: (step) => {
      if (step === at) process.kill(process.pid, "SIGKILL")
    },
  },
)
