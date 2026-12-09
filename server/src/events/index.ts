import mitt from "mitt"
import type { Activity, Events, ServerEvent } from "../api/types.ts"
import type { Db } from "../db/index.ts"

type Refs = { rootFolderId?: number; jobId?: number }

// Everything the dashboard shows live goes through here. The WebSocket forwards each event as it is.
export function createBus(db: Db) {
  const emitter = mitt<Events>()

  return {
    emit: emitter.emit,
    subscribe(listener: (event: ServerEvent) => void) {
      const forward = (type: keyof Events, data: Events[keyof Events]) => listener({ type, data } as ServerEvent)
      emitter.on("*", forward)
      return () => emitter.off("*", forward)
    },
    // Writes a line to the activity feed and tells the dashboard about it.
    record(kind: Activity["kind"], message: string, refs: Refs = {}) {
      const at = Date.now()
      const { lastInsertRowid } = db.run("insert into activity (at, kind, message, root_id, job_id) values (?, ?, ?, ?, ?)", [
        at,
        kind,
        message,
        refs.rootFolderId ?? null,
        refs.jobId ?? null,
      ])
      emitter.emit("activity", { id: Number(lastInsertRowid), at, kind, message, ...refs })
    },
  }
}

export type Bus = ReturnType<typeof createBus>
