import { Database } from "bun:sqlite"

// The schema as release 0.1.0 made it. That release kept no version number, so this step is written to run
// harmlessly over a database it created.
const first = `
create table if not exists settings (
  key text primary key,
  value text not null
);

create table if not exists root_folders (
  id integer primary key,
  path text not null unique,
  name text not null,
  kind text not null,
  profile text not null,
  mode text not null,
  language text not null default 'eng',
  created_at integer not null,
  scanned_at integer
);

create table if not exists files (
  id integer primary key,
  root_id integer not null references root_folders(id) on delete cascade,
  path text not null unique,
  size integer not null,
  mtime integer not null,
  nlink integer not null default 1,
  probe text,
  probe_error text,
  scanned_at integer not null
);
create index if not exists files_root on files(root_id);

create table if not exists issues (
  id integer primary key,
  file_id integer not null references files(id) on delete cascade,
  rule text not null,
  severity text not null,
  title text not null,
  detail text not null,
  data text not null,
  fixable integer not null,
  blocked text,
  status text not null default 'open',
  created_at integer not null,
  unique (file_id, rule)
);
create index if not exists issues_status on issues(status);

create table if not exists jobs (
  id integer primary key,
  root_id integer,
  file_id integer,
  issue_id integer,
  path text not null,
  rule text not null,
  title text not null,
  summary text not null,
  kind text not null,
  plan text not null,
  status text not null,
  phase text,
  progress real not null default 0,
  command text,
  log text,
  checks text,
  before text,
  after text,
  error text,
  recycle_path text,
  original text,
  size integer,
  created_at integer not null,
  started_at integer,
  finished_at integer
);
create index if not exists jobs_status on jobs(status);

create table if not exists journal (
  id integer primary key,
  job_id integer not null,
  step text not null,
  data text,
  at integer not null
);
create index if not exists journal_job on journal(job_id);

create table if not exists activity (
  id integer primary key,
  at integer not null,
  kind text not null,
  message text not null,
  root_id integer,
  job_id integer
);
`

// Radarr, Sonarr and the like, asked which files in a library they know about.
const connections = `
create table connections (
  id integer primary key,
  kind text not null,
  name text not null,
  url text not null,
  key text not null,
  created_at integer not null
);
`

// Things moved out of a library into its Recycling Bin, and what became of each.
const removals = `
create table removals (
  id integer primary key,
  path text not null,
  bin_path text not null,
  root text not null,
  kind text not null,
  size integer not null,
  files integer not null,
  status text not null,
  created_at integer not null,
  finished_at integer
);
create index removals_status on removals (status);
`

// Where to send word of what happened. `fields` holds what was entered, passwords included.
const notifiers = `
create table notifiers (
  id integer primary key,
  name text not null,
  service text not null,
  fields text not null,
  events text not null,
  enabled integer not null default 1,
  last_at integer,
  last_error text,
  created_at integer not null
);
`

// Who started a fix: null when someone asked for it, 'trial' or 'auto' when it came from a folder that fixes automatically.
// A file remembers which rules have been fixed on it as it now is, so one that still has the problem isn't fixed in a loop.
const automatic = `
alter table jobs add column origin text;
alter table files add column fixed text;
`

// Every change to the schema goes on the end of this list and is never edited afterwards.
// A database runs each step once, in order, and keeps count of them in its user_version.
const migrations = [first, connections, removals, notifiers, automatic]

function migrate(db: Database) {
  const done = db.query<{ user_version: number }, []>("pragma user_version").get()!.user_version
  if (done > migrations.length) {
    throw new Error("This database was written by a newer version of Doctarr. Run that version, or put back an older copy of the config folder.")
  }
  for (let step = done; step < migrations.length; step++) {
    db.transaction(() => {
      db.run(migrations[step]!)
      db.run(`pragma user_version = ${step + 1}`)
    })()
  }
}

export function openDb(path: string) {
  const db = new Database(path, { create: true, strict: true })
  db.run("pragma journal_mode = wal")
  db.run("pragma synchronous = full")
  db.run("pragma foreign_keys = on")
  db.run("pragma busy_timeout = 5000")
  migrate(db)
  return db
}

export type Db = Database

export type RootRow = {
  id: number
  path: string
  name: string
  kind: string
  profile: string
  mode: string
  language: string
  created_at: number
  scanned_at: number | null
}

export type FileRow = {
  id: number
  root_id: number
  path: string
  size: number
  mtime: number
  nlink: number
  probe: string | null
  probe_error: string | null
  fixed: string | null
}

export type JobRow = {
  id: number
  root_id: number | null
  file_id: number | null
  issue_id: number | null
  path: string
  rule: string
  title: string
  summary: string
  kind: string
  plan: string
  status: string
  phase: string | null
  progress: number
  command: string | null
  log: string | null
  checks: string | null
  before: string | null
  after: string | null
  error: string | null
  recycle_path: string | null
  original: string | null
  size: number | null
  origin: string | null
  created_at: number
  started_at: number | null
  finished_at: number | null
}

export function setting<T>(db: Db, key: string, fallback: T): T {
  const row = db.query<{ value: string }, [string]>("select value from settings where key = ?").get(key)
  return row ? (JSON.parse(row.value) as T) : fallback
}

export function setSetting(db: Db, key: string, value: unknown) {
  db.run("insert into settings (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", [
    key,
    JSON.stringify(value),
  ])
}

export const roots = (db: Db) => db.query<RootRow, []>("select * from root_folders order by name").all()
export const rootById = (db: Db, id: number) => db.query<RootRow, [number]>("select * from root_folders where id = ?").get(id) ?? undefined
