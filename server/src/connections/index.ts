import type { Connection, ConnectionCheck, ConnectionKind } from "../api/types.ts"
import { roots, type Db } from "../db/index.ts"
import { arrSnapshot, ConnectionError, trimmed, type Snapshot } from "./arr.ts"
import { locate } from "./claims.ts"
import { below } from "./paths.ts"

type Row = { id: number; kind: ConnectionKind; name: string; url: string; key: string; created_at: number }
type Fields = { kind: ConnectionKind; name?: string; url: string; key: string }

const fresh = 5 * 60_000

// Radarr, Sonarr and the like: the apps that know which files in a library are meant to be there.
export function createConnections({ db }: { db: Db }) {
  // What each app last said. Asking again for every page view would hammer it.
  const cache = new Map<number, { at: number; snapshot: Snapshot }>()

  const rows = () => db.query<Row, []>("select * from connections order by name").all()
  const row = (id: number) => db.query<Row, [number]>("select * from connections where id = ?").get(id) ?? undefined
  // The key stays on the server. The dashboard only ever sends one, it never reads one back.
  const shown = ({ id, kind, name, url }: Row): Connection => ({ id, kind, name, url })

  const ask = (target: { kind: ConnectionKind; url: string; key: string }) => arrSnapshot(target.kind, target)

  async function snapshot(id: number, maxAge: number = fresh) {
    const held = cache.get(id)
    if (held && Date.now() - held.at <= maxAge) return held.snapshot
    const connection = row(id)
    if (!connection) throw new ConnectionError("That connection is no longer there")
    const taken = await ask(connection)
    cache.set(id, { at: Date.now(), snapshot: taken })
    return taken
  }

  // What the dashboard shows about a connection: what answered, how much it tracks, and where its folders are here.
  async function describe(taken: Snapshot): Promise<ConnectionCheck> {
    const known = roots(db)
    const folders = []
    for (const root of taken.roots) {
      const tracked = taken.files.filter((file) => below(root.path, file)).length
      const place = tracked ? await locate(taken, root.path, known.map((folder) => folder.path)) : undefined
      folders.push({
        remote: root.path,
        tracked,
        local: place?.proven ? place.local : undefined,
        found: place?.proven ? place.found : undefined,
        rootFolderId: place?.proven ? known.find((folder) => folder.path === place.local)?.id : undefined,
      })
    }
    return { app: taken.app, version: taken.version, titles: taken.folders.length, files: taken.files.length, folders }
  }

  return {
    list: () => rows().map(shown),
    rows,
    snapshot,
    describe,

    // Tries an address and key without saving them. A saved connection's key is used when none is given.
    async test({ id, ...target }: { id?: number; kind: ConnectionKind; url: string; key?: string }) {
      const key = target.key || (id === undefined ? undefined : row(id)?.key)
      if (!key) throw new ConnectionError("Enter the API key")
      return describe(await ask({ ...target, key }))
    },

    // `again` asks the app now instead of using what it said a few minutes ago.
    async check(id: number, again = false) {
      return describe(await snapshot(id, again ? 0 : fresh))
    },

    async add(fields: Fields) {
      const taken = await ask(fields)
      const { lastInsertRowid } = db.run("insert into connections (kind, name, url, key, created_at) values (?, ?, ?, ?, ?)", [
        fields.kind,
        fields.name || taken.app,
        trimmed(fields.url),
        fields.key,
        Date.now(),
      ])
      const id = Number(lastInsertRowid)
      cache.set(id, { at: Date.now(), snapshot: taken })
      return shown(row(id)!)
    },

    async change(id: number, changes: { name?: string; url?: string; key?: string }) {
      const before = row(id)
      if (!before) throw new ConnectionError("That connection is no longer there")
      const after = { ...before, name: changes.name || before.name, url: trimmed(changes.url ?? before.url), key: changes.key || before.key }
      const taken = await ask(after)
      db.run("update connections set name = ?, url = ?, key = ? where id = ?", [after.name, after.url, after.key, id])
      cache.set(id, { at: Date.now(), snapshot: taken })
      return shown(after)
    },

    remove(id: number) {
      cache.delete(id)
      db.run("delete from connections where id = ?", [id])
    },
  }
}

export type Connections = ReturnType<typeof createConnections>
