# Doctarr

Doctarr checks every file in a media library against what your TV can actually play, says what is wrong in plain words, and fixes it without re-encoding the video.

It exists because of one problem: a Samsung TV plays a file untouched only when the first audio track is one it can decode. A release whose first track is TrueHD or DTS gets its audio converted on the fly by the media server, and that is where playback stalls. Doctarr finds those files and puts a playable track first.

It runs as one container beside Sonarr and Radarr, and borrows their conventions: `/config`, `PUID` and `PGID`, an API under `/api/v1` with an `X-Api-Key` header, root folders, a queue and a history.

## Install

```yaml
services:
  doctarr:
    image: ghcr.io/chezzzer/doctarr:0.1.0
    container_name: doctarr
    restart: unless-stopped
    ports:
      - 8787:8787
    environment:
      PUID: 1000
      PGID: 1000
      TZ: Etc/UTC
    volumes:
      - /path/to/config:/config
      - /path/to/movies:/media/movies
      - /path/to/tv:/media/tv
    deploy:
      resources:
        limits:
          memory: 2G
```

Then open `http://<host>:8787`.

- Mount media read-write. Doctarr only reads until you tell it to fix a file, but a fix needs to write.
- Use the `PUID` and `PGID` that own your media, the same ones Sonarr and Radarr run as.
- On CasaOS, import [docker-compose.yml](docker-compose.yml) through App Store, Custom Install, Import, then change the two media folders.

## First run

A three-step wizard asks where the library is, what it plays on, and whether Doctarr may fix files or should only report. The first scan starts as soon as it is done. Nothing in a library changes until you press Fix.

## What it checks

| Rule | What it means | Fix |
| --- | --- | --- |
| First audio track can't be played | The first audio track is a format the device can't decode | Move a playable track to the front, or add a Dolby Digital Plus track made from the best one and put it first |
| Default audio flag on an unplayable track | A playable track is first, but the default flag sits on one that isn't | Move the default flag. The file is edited in place, not rewritten |
| No audio in your language | No track is tagged with the root folder's language | Reported only |

Each root folder is checked against a device profile:

- **Samsung TV** (Tizen): no TrueHD or DTS, and the first audio track decides whether the file plays untouched.
- **Generic**: trusts the player and flags only what almost nothing can play.

Fixes are offered for Matroska files (`.mkv`). Other containers are reported.

## How a fix works

A fix must never damage a library, so every one follows the same steps:

1. The new file is built beside the original in a `.doctarr-tmp` folder. Video, subtitles, chapters, attachments and the existing audio are copied as they are. Only the new audio track is encoded.
2. The new file is checked against the original: it opens and reads cleanly, runs the same length, still has every original track, chapter and attachment, carries the same HDR and Dolby Vision data, has bit-identical video, and its new audio decodes from start to end.
3. Only then is the original moved into a Recycling Bin (`.doctarr-recycle` inside the root folder) and the new file renamed into place, keeping the original's name, owner and permissions.
4. The original stays in the bin for 14 days, or until you confirm the fix is good. Until then Undo puts it back.

If a check fails, or the container stops halfway, the original is left exactly as it was. Each step is written to a journal first, and whatever a crash left half done is finished or undone at the next start.

Other safeguards:

- A file is left alone until it has gone five minutes without changing, so downloads still being written are never touched.
- Hardlinked files are reported but not fixed unless you allow it in Settings. Fixing one breaks the link to the copy a torrent client is still seeding.
- A fix is refused when the folder has less free space than the file's size plus ten percent.
- ffmpeg runs one fix at a time, on two threads, and is stopped if it passes its memory limit.
- A file whose fix failed is left out of "fix all" until it changes or you retry it by name.

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `PUID`, `PGID` | `1000` | User and group the app runs as |
| `UMASK` | `002` | Mask for files and folders it creates |
| `TZ` | `Etc/UTC` | Time zone. The nightly check runs at 03:00 |
| `PORT` | `8787` | Port inside the container |
| `URL_BASE` | empty | Path prefix behind a reverse proxy, such as `/doctarr` |
| `SETTLE_SECONDS` | `300` | How long a file must go unchanged before it is checked |
| `FFMPEG_THREADS` | `2` | Threads ffmpeg may use |
| `FFMPEG_MEMORY_MB` | `1024` | Memory at which a running ffmpeg is stopped |

Everything else is set in the dashboard: root folders, the device and mode of each, how long originals are kept, and whether hardlinked files may be fixed.

On NFS or SMB shares the kernel may not report file changes. Set `CHOKIDAR_USEPOLLING=1` to have the watcher poll instead. The nightly check finds anything the watcher missed either way.

## API

Everything the dashboard does goes through the API, with the key in an `X-Api-Key` header or an `apikey` query parameter. The key is under Settings, About.

```
GET    /api/v1/system/status
GET    /api/v1/overview
GET    /api/v1/rootfolder              POST, PUT /:id, DELETE /:id
GET    /api/v1/issue                   GET /:id, PUT /:id
POST   /api/v1/issue/fix               { "ids": [1, 2] } or { "all": true }
GET    /api/v1/queue
GET    /api/v1/history
GET    /api/v1/job/:id                 DELETE /:id, POST /:id/restore, POST /:id/confirm
POST   /api/v1/command                 { "name": "RescanFolders" }
GET    /api/v1/config                  PUT
GET    /ws?apikey=...                  live events
GET    /ping
```

## Good to know

- **There is no login yet.** Like the arr apps before you turn authentication on, anyone who can open the page can use it, and the page reads the API key from `/initialize.json`. Keep it on your LAN or behind a proxy that asks for a password.
- After a fix, Plex and Jellyfin see a changed file and analyse it again. A track added at the front also shifts stream numbers, so a per-user audio choice saved for that file can reset.
- Symlinks are not followed.
- Filters on the Issues page live in the URL, so a filtered view can be bookmarked.

## Development

Needs [Bun](https://bun.sh) and Docker.

```sh
bun install
docker compose -f compose.dev.yml up -d app   # API on :8787, with ffmpeg and mkvtoolnix
bun run --cwd web dev                         # dashboard on :5173, proxied to the API
bun run test                                  # the test suite, in the Linux container
bun run typecheck
```

`docker compose -f compose.dev.yml run --rm app bun test/seed.ts` builds a small demo library in the dev container's `/media`, with one file for each case the dashboard handles.

The server is Bun, Fastify and `bun:sqlite`. The dashboard is React, Vite, Tailwind and shadcn/ui. Plumbing comes from libraries rather than being written here: p-queue for the job queue, chokidar for watching, croner for the nightly check, mitt for the event bus, zod for validation, TanStack Query and Table, React Router, partysocket.

## Defaults chosen

Decisions made while building, all easy to change:

- Port 8787.
- Originals are kept 14 days.
- New root folders start in "Ask before fixing". Nothing is ever fixed without a click.
- The added track is Dolby Digital Plus at 640 kb/s for 5.1 (448 for 3 to 4 channels, 256 for stereo, 128 for mono). Sources with more than six channels are mixed down to 5.1. The original track stays as the next one.
- A commentary, a stereo downmix or a track in another language is never promoted to first.
- The preferred audio language of a root folder defaults to English.
- One fix runs at a time.
- SQL is written by hand against `bun:sqlite`, with no ORM. There is no schema migration step yet, since there is only one schema.

## What is tested

Run by `bun run test` inside the Linux image, against real files built with ffmpeg:

- The three rules and both device profiles, including what must not be promoted to first.
- A fix from start to end: build, checks, swap, Recycling Bin, restore byte for byte, confirm, and a flag edit with its undo.
- What must not happen: output that is corrupt, has re-encoded video or has lost a subtitle track is thrown away. A fix does not start without enough free space, on a file still being written, on a hardlinked file, or from a plan that no longer matches the file. The swap stops if the original changes while the fix runs.
- A crash after the build, between recycling the original and renaming the new file, and right after the swap, each followed by the repair at the next start.
- ffmpeg being stopped at its memory limit and on cancel.
- The API, the queue and the WebSocket end to end, report mode, ignoring an issue, the watcher, and serving the dashboard under a URL base.

Checked by hand on the built image: running as a non-root user, a `docker kill` in the middle of a fix followed by a restart, static files and deep links with and without `URL_BASE`, and the arm64 build starting under emulation.

The dashboard was checked by hand in a browser: every screen and dialog at desktop and phone widths in the dark theme, and the main screens in the light theme. It has no automated tests.

Not tested:

- Real Dolby Vision and HDR10+ files. The check that their data is unchanged exists, but no test file carries any.
- The Recycling Bin emptying itself once an original's time is up. The code is there, with no test.
- A real Samsung TV. The profile comes from Samsung's published format support and one household's experience.
- Libraries on NFS or SMB.
- Very large libraries. The biggest scan tried was 700 files, and the longest run of fixes was 122.
- arm64 hardware. The image was only run under emulation.

## Not yet

Planned next: a Recycling Bin page, an automatic mode that fixes new files after a trial run you approve, bulk selection and saved views on the Issues page, a command palette, and a login.

## Licence

[MIT](LICENSE)
