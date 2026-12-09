import { Database } from "bun:sqlite"

const schema = `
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
  created_at integer not null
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
  updated_at integer not null,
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

export function openDb(path: string) {
  const db = new Database(path, { create: true, strict: true })
  db.run("pragma journal_mode = wal")
  db.run("pragma synchronous = full")
  db.run("pragma foreign_keys = on")
  db.run("pragma busy_timeout = 5000")
  db.run(schema)
  return db
}

export type Db = Database
