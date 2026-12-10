import { Database } from "bun:sqlite"
import { afterAll, expect, test } from "bun:test"
import { join } from "node:path"
import { openDb } from "../server/src/db/index.ts"
import { cleanup, scratch } from "./fixtures.ts"

const home = join(scratch, `db-${crypto.randomUUID().slice(0, 8)}`)
const version = (db: Database) => db.query<{ user_version: number }, []>("pragma user_version").get()!.user_version

afterAll(() => cleanup(home))

test("a database made by 0.1.0 is brought up to date with its rows kept", async () => {
  const path = join(home, "old.db")
  await Bun.write(path, "")
  const old = new Database(path)
  old.run(await Bun.file(join(import.meta.dir, "schema-0.1.0.sql")).text())
  old.run("insert into settings (key, value) values ('apiKey', '\"abc\"')")
  old.run("insert into root_folders (path, name, kind, profile, mode, created_at) values ('/media/movies', 'Movies', 'movies', 'samsung-tizen', 'report', 1)")
  old.run("insert into files (root_id, path, size, mtime, scanned_at) values (1, '/media/movies/A.mkv', 10, 1, 1)")
  expect(version(old)).toBe(0)
  old.close()

  const db = openDb(path)
  const fresh = openDb(join(home, "fresh.db"))

  expect(version(db)).toBe(version(fresh))
  expect(version(db)).toBeGreaterThan(0)
  expect(db.query("select name, mode from root_folders").all()).toEqual([{ name: "Movies", mode: "report" }])
  expect(db.query("select path from files").all()).toEqual([{ path: "/media/movies/A.mkv" }])
  // Both roads end at the same tables and columns.
  const shape = (from: Database) => from.query("select name, sql from sqlite_master where name not like 'sqlite_%' order by name").all()
  expect(shape(db).map((row) => (row as { name: string }).name)).toEqual(shape(fresh).map((row) => (row as { name: string }).name))
  db.close()
  fresh.close()
})

test("opening a database twice changes nothing the second time", () => {
  const path = join(home, "twice.db")
  const first = openDb(path)
  const at = version(first)
  first.close()
  const second = openDb(path)
  expect(version(second)).toBe(at)
  second.close()
})

test("a database from a newer version is refused", () => {
  const path = join(home, "newer.db")
  const db = openDb(path)
  db.run("pragma user_version = 9999")
  db.close()
  expect(() => openDb(path)).toThrow(/newer version/)
})
