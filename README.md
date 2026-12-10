<p align="center">
  <img src="web/public/doctarr.svg" width="84" height="84" alt="Doctarr logo">
</p>

<h1 align="center">Doctarr</h1>

<p align="center">
  Finds the files in your media library that your TV can't play,<br>
  and fixes them without re-encoding the video.
</p>

<p align="center">
  <a href="https://github.com/chezzzer/doctarr/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/chezzzer/doctarr/release.yml?branch=main&label=build" alt="Build status"></a>
  <a href="https://github.com/chezzzer/doctarr/releases"><img src="https://img.shields.io/github/v/release/chezzzer/doctarr?label=release" alt="Latest release"></a>
  <a href="https://github.com/chezzzer/doctarr/pkgs/container/doctarr"><img src="https://img.shields.io/badge/image-ghcr.io-0369a1?logo=docker&logoColor=white" alt="Container image on ghcr.io"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/chezzzer/doctarr" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/status-beta-d97706" alt="Status: beta">
</p>

<p align="center">
  <img src="docs/overview.png" width="900" alt="The Overview page. One fix waits for an OK in a folder that is fixed automatically. Each root folder has a scale of healthy and broken files, with the problems found listed below.">
</p>

Doctarr checks every file in a media library against what your TV can play, says what is wrong in plain words, and fixes it when you ask, or by itself once the first few fixes have had your OK. It runs as one Docker container and only needs your media folders. Connect Radarr or Sonarr as well and it finds the files in your library that they have forgotten about, and clears them out when you say so.

It started with Samsung TVs. A Samsung TV plays a file untouched only when the first audio track is one it can decode. When that track is TrueHD or DTS, the media server converts the audio as the file plays, and that is where playback stalls. Doctarr finds those files and puts a playable track first. The video is copied, never re-encoded.

> [!WARNING]
> Doctarr is in beta. Its tests run on small generated files, and it has had little use on real libraries. Fix one file and play it before you fix the rest. [What is tested](#what-is-tested) lists what has and hasn't been tried.

## Run it

### Docker Compose

```yaml
services:
  doctarr:
    image: ghcr.io/chezzzer/doctarr:0.2.0
    container_name: doctarr
    restart: unless-stopped
    ports:
      - 3628:3628
    environment:
      PUID: 1000
      PGID: 1000
      TZ: Etc/UTC
    volumes:
      - /path/to/config:/config
      - /path/to/movies:/media/movies
      - /path/to/tv:/media/tv
      # Optional: lets the Untracked page find downloads that were left behind.
      # - /path/to/downloads:/downloads
    deploy:
      resources:
        limits:
          memory: 2G
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: "3"
```

```sh
docker compose up -d
```

Then set a password, and open `http://<host>:3628`:

```sh
docker exec -it doctarr doctarr password
```

### Docker

```sh
docker run -d --name doctarr --restart unless-stopped \
  -p 3628:3628 \
  -e PUID=1000 -e PGID=1000 -e TZ=Etc/UTC \
  -v /path/to/config:/config \
  -v /path/to/movies:/media/movies \
  -v /path/to/tv:/media/tv \
  --memory 2g \
  --log-opt max-size=10m --log-opt max-file=3 \
  ghcr.io/chezzzer/doctarr:0.2.0
```

### CasaOS

App Store, Custom Install, Import, then paste [docker-compose.yml](docker-compose.yml) and change the two media folders.

### Before you start it

- **Mount media read-write.** Doctarr only reads until you ask it to fix a file, but a fix has to write.
- **Use the `PUID` and `PGID` that own your media**, the same ones Sonarr and Radarr run as.
- **Keep it off the open internet.** There is a login, but it is new. See [Signing in](#signing-in).

Image tags: `0.2.0` is this release, `0.2` follows its patch releases, `latest` is the newest release, and `main` is the newest commit.

### Upgrading from 0.1.0

- Change the image tag to `0.2.0` and the port mapping to `3628:3628`. Version 0.1.0 listened on 8787. Set `PORT=8787` instead if you want to keep the old port.
- Start the container, then run `docker exec -it doctarr doctarr password`. 0.1.0 had no login, and nobody can sign in until that command has made the account.
- Your root folders, issues, history and API key are kept. The database in `/config` is brought up to date when the container starts.
- For the Untracked page, connect Radarr and Sonarr under Settings, Connections. Mount your download folder as well if you want leftover downloads listed.
- Set `TZ` to your time zone before you give automatic fixing its hours.

## Signing in

The dashboard has one account. It is made on the machine Doctarr runs on, never from the browser:

```sh
docker exec -it doctarr doctarr password
```

The command asks for your email and a password. Run it again if you forget the password. It sets a new one and signs every browser out.

| Option | What it does |
| --- | --- |
| `--generate` | Makes a random password and prints it |
| `--stdin` | Reads the password from standard input, for scripts. Use `docker exec -i` |
| `--email <address>` | Sets the account's email without asking |

The email and the password can also be changed under Settings, Account. A session lasts 30 days. Sign-in attempts are limited to about ten a minute for each address. Behind a reverse proxy every visitor may arrive from the proxy's address, and then they share that limit.

Behind a reverse proxy, pass the `Host` header through. In plain nginx that is `proxy_set_header Host $host;`. Doctarr compares it with the page a request came from, and turns away requests from any other site. If the proxy serves https, have it send `X-Forwarded-Proto` so the cookie is marked Secure.

If your proxy already asks for a password, set `AUTH=none` and Doctarr won't ask for one.

## First run

A wizard asks three things:

1. **Where is your library?** Pick each folder of movies or shows. Each one becomes a root folder.
2. **What do you watch on?** Samsung TV, LG TV, Roku, or Generic for no device in particular.
3. **What may Doctarr do?** Ask before fixing, Fix automatically, or Report only.

The first scan starts when you finish. Nothing in a library changes until you click Fix.

## Using it

- **Overview** shows how much of each root folder is healthy and which problems were found. One button fixes everything that can be fixed.
- **Issues** lists every affected file. Open one to see its audio tracks now and after the fix, what the fix changes, how long it takes and how much space it needs.
- **Untracked** lists what is in your library that Radarr and Sonarr don't track, and moves what you tick to the Recycling Bin. See [Untracked files](#untracked-files).
- **Activity** is the queue and the history. Each fix lists the checks it passed, with buttons to restore the original or confirm the fix.
- **Recycling Bin** lists everything waiting to be deleted: the originals that fixes replaced and whatever you removed as untracked. Put a thing back, or delete it now.
- **Settings** holds the root folders and what Doctarr may do in each, the hours for automatic fixing, the connections to Radarr and Sonarr, the download folders, where notifications go, your account, how long originals are kept, and whether hardlinked files may be fixed.

<p align="center">
  <img src="docs/issue.png" width="49%" alt="An issue open, with the file's audio tracks now and after the fix">
  <img src="docs/activity.png" width="49%" alt="A finished fix in Activity, with its checks and the buttons to restore the original or confirm the fix">
</p>

On a phone the pages are in a bar at the bottom of the screen. Recycling Bin, Settings and the theme are under More.

Doctarr can sit on a phone's home screen and open without the browser's bars. On an iPhone, use Share, then Add to Home Screen. Chrome on Android offers Install app only over https. Over plain http it adds a shortcut that opens in a browser tab. Nothing works offline, because every page needs the server.

<p align="center">
  <img src="docs/phone.png" width="260" alt="The Overview page at a phone's width, with the pages in a bar at the bottom of the screen">
</p>

## What it checks

| Rule | What it means | Fix |
| --- | --- | --- |
| First audio track can't be played | The first audio track is a format the device can't decode | Move a playable track to the front, or add a Dolby Digital Plus track made from the best one and put it first |
| Default audio flag on an unplayable track | A playable track is first, but the default flag sits on one that isn't | Move the default flag. The file is edited in place, not rewritten |
| No audio in your language | No track is tagged with the root folder's language | Reported only |

Each root folder is checked against a device profile:

| Device | What it can't play | Where that comes from |
| --- | --- | --- |
| Samsung TV (Tizen) | TrueHD and DTS. The first audio track decides whether the file plays untouched | Samsung's published format support and one household's TV |
| LG TV (webOS) | TrueHD | [LG's format list](https://webostv.developer.lge.com/develop/specifications/video-audio-250), which has no TrueHD in any year checked |
| LG TV without DTS | TrueHD and DTS | The same list marks DTS as missing on some models. Pick this one if DTS is silent on yours |
| Roku | TrueHD and DTS | [Roku's format list](https://developer.roku.com/dev/docs/media). It passes DTS on to a receiver and can't decode it itself |
| Generic | Nothing common. It trusts the player | |

The LG and Roku profiles come from those pages and were not tried on the devices. The pages list what the device decodes by itself, so a TV or player that hands its audio to a receiver may play more than its profile says. Where a page doesn't settle a format, the profile counts it as playable, so a profile only flags what its source says the device can't decode. There is no profile yet for a Roku with a receiver that decodes DTS. The Roku profile still flags DTS there, and Generic flags neither DTS nor TrueHD.

Fixes are offered for Matroska files (`.mkv`). Other containers are reported.

## How a fix works

A fix must never leave a library worse off, so every one follows the same steps:

1. The new file is built beside the original in a `.doctarr-tmp` folder. Video, subtitles, chapters, attachments and the existing audio are copied as they are. Only the new audio track is encoded.
2. The new file is checked against the original. It has to open and read cleanly, run the same length, and still have every original track, chapter and attachment. Its HDR and Dolby Vision data has to match, its video has to be identical bit for bit, and its new audio has to decode from start to end.
3. Only then is the original moved into a Recycling Bin (`.doctarr-recycle` inside the root folder) and the new file renamed into place. It keeps the original's name, owner and permissions.
4. The original stays in the bin for 14 days, or until you confirm the fix is good. Until then, Undo puts it back.

If a check fails, or the container stops halfway, the original is left exactly as it was. Each step is written to a journal first, and whatever a crash left half done is finished or undone at the next start.

Other safeguards:

- A file is left alone until it has gone five minutes without changing, so a download still being written is never touched.
- Hardlinked files are reported but not fixed unless you allow it in Settings. Fixing one breaks the link to the copy a torrent client is still seeding.
- A fix is refused when the folder has less free space than the file's size plus ten percent.
- ffmpeg runs one fix at a time, on two threads, and is stopped if it passes its memory limit.
- A file whose fix failed is left out of "fix all" until it changes or you retry it by name.

## Automatic fixing

A root folder set to **Fix automatically** has its files fixed as they arrive, by the same steps as any other fix. Start a folder on Ask before fixing and run a few fixes by hand first. No fix has been through a real release yet, see [Not tested](#what-is-tested).

Nothing runs before you say so. For each kind of problem, the first 3 fixes wait for your OK. Overview shows which files they are and what each fix does. Once you start them and all 3 finish, that problem is fixed without asking from then on, in every automatic folder. The trial does not stop a second time, so play the three files before a big library is far along, or set the folder back to Ask until you have.

After that, one fix is started at a time, smallest file first, and only when no fix that you asked for is waiting.

To keep that work to the night, set **Hours** under Settings, Automatic fixing, such as 01:00 to 07:00. Outside them no fix is started unasked. A fix that is running when the hours end is left to finish, and fixes you start yourself run at any time. The times are read on the server's clock, which the setting shows, so set `TZ` to your own time zone.

A problem stops being fixed by itself, and tells you, when:

- 3 automatic fixes in a row fail.
- A file was fixed and the same problem is still found on it.
- You put back the original of a fix that ran unasked.

Resume it under Settings, Automatic fixing. "Ask before the next 3" there starts the trial over.

Some files are never fixed unasked: one whose fix failed, one whose fix you put back, and a hardlinked one. A fix that needs more room than the disk has waits for space instead of failing. The untracked list is never cleared by itself.

## Untracked files

A library collects things nobody is keeping track of: a show removed from Sonarr whose folder stayed, a download that was never imported, an old copy next to the one Radarr upgraded to. Add Radarr and Sonarr under Settings, Connections, and the Untracked page lists them with their size:

- a folder in the library with no movie or show behind it
- a video lying loose in the library folder
- a second video in a movie's or show's folder that the app doesn't know
- a download left behind in a download folder

Tick what you don't want and move it to the Recycling Bin. Nothing is ever removed by itself.

<p align="center">
  <img src="docs/untracked.png" width="900" alt="The Untracked page, listing a forgotten show folder, downloads that were never imported, and loose videos, each with its size">
</p>

A removed item is renamed into `.doctarr-recycle` inside its own library folder, so the move is instant and takes no extra space. It waits there as long as a fix's original does, 14 days unless you change it, and is then deleted. Until then the Recycling Bin page puts it back where it was. It won't put a thing back over something that has taken its place.

Just before anything moves, Doctarr asks the apps again and looks at the item again. One that an app has picked up since, that changed after it was listed, or that holds a file a fix is working on stays where it is, and you are told why.

Doctarr asks the apps what they track and changes nothing in them. An API key is stored in `/config` and never sent back to the browser.

The list is built to miss something before it names a file that belongs:

- A folder is compared only when at least nine in ten of the files the app tracks are found in it. A library that is mounted somewhere else, or not mounted at all, lists nothing.
- A file any connected app tracks is never listed. A hardlink to a tracked file counts as that file.
- A folder is listed only when the app reports it as unmapped too.
- Subtitles, artwork, `.nfo` files and extras are left alone. Extras are folders such as `Featurettes` and `Trailers`, and files ending in `-trailer` and the like.
- Anything that changed in the last 7 days, or is named in a download queue, is left out. The 7 is in Settings.
- When one connected app doesn't answer, nothing is listed.
- Two apps can share a folder, such as a second Radarr for 4K. A folder has to be unknown to both.

The library has to be mounted in the Doctarr container, but not at the path the app uses. Doctarr finds the folder by the files in it, looking in your root folders and under `/media`, `/data` and `/mnt`. A connection also offers the app's library folders as root folders, so you don't pick them by hand.

### Download folders

A download client's finished folder fills up with releases that were never imported, or were copied into the library and left behind. Mount that folder in the Doctarr container, then add it under Settings, Untracked files.

Everything directly inside a download folder is one item. A folder named after a category that Radarr or Sonarr gives its downloads, such as `Movies` or `tv`, is opened instead, and each thing in it is one item. Each item has one of three labels:

| Label | What it means |
| --- | --- |
| Download | No video in it matches a file in a library. It was probably never imported. |
| Imported download | Every video in it is the same size, to the byte, as a file Radarr or Sonarr tracks. It is most likely a copy of what is already in the library. The sizes come from the apps, so this works without the library mounted. |
| Linked download | Every video in it is hardlinked somewhere else, usually into the library by a torrent client setup. Removing it frees no space and stops the torrent seeding. |

Choosing everything on the page leaves linked downloads out. Tick one yourself if you want it gone.

A download that is still in Radarr's or Sonarr's queue, or changed in the last 7 days, isn't listed. Neither is a folder with a queued download anywhere inside it. Without a connection nothing in a download folder is listed, because there would be no queue to check. A removed download goes to `.doctarr-recycle` inside the download folder itself.

Built against Radarr 7.0 and Sonarr 4.0.

## Notifications

Doctarr can tell you when a scan finds new problems, when fixes finish, when one fails, and when something needs a look, such as a library that suddenly reads as empty. Add one under Settings, Notifications, and choose which of those four it is told about.

| Send to | What you enter |
| --- | --- |
| Email | Your mail server, port, sign-in and the addresses it goes to. |
| Discord | A channel's webhook address. |
| ntfy | A server and a topic, with an access token for a protected topic. |
| Webhook | Any address. It gets a POST with JSON: `{ "title": "...", "message": "..." }`. |
| Other | A [Shoutrrr](https://shoutrrr.nickfedor.com/services/overview/) address, for Gotify, Telegram, Slack, Pushover, Matrix, Teams and the rest. |

A scan or a run of fixes is one message. Doctarr waits until nothing new has happened for a minute and the queue is empty, then sends what happened since the last message, with the first ten files of each kind named. A long run is cut off after 30 minutes, and what follows goes in the next message.

```
Doctarr: 2 files fixed, 3 new problems

Fixed
  Low Tide (2013).mkv
  Night Ferry (2011).mkv
Each original is kept for 14 days.

New problems
In Movies
  Copper Sky (2010).mkv: Samsung TVs can't play this file's first audio track
  Field Notes (2007).mkv: Samsung TVs can't play this file's first audio track
  Glass Orchard (2021).mkv: No audio track in your language
```

Send a test from the dialog before you save, or from the row afterwards. A message that fails shows its error on the row. Passwords, tokens and webhook addresses are saved in `/config` and never sent back to the browser, and an edit that leaves one empty keeps the saved one.

The sending is done by [Shoutrrr](https://github.com/nicholas-fedor/shoutrrr), which is in the image.

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `PUID`, `PGID` | `1000` | User and group the app runs as |
| `UMASK` | `002` | Mask for files and folders it creates |
| `TZ` | `Etc/UTC` | Time zone. The nightly check runs at 03:00, and the hours for automatic fixing are read in it |
| `PORT` | `3628` | Port inside the container |
| `URL_BASE` | empty | Path prefix behind a reverse proxy, such as `/doctarr` |
| `AUTH` | `login` | `none` turns the login off. Only for use behind a proxy that asks for a password itself |
| `SETTLE_SECONDS` | `300` | How long a file must go unchanged before it is checked. A day at most |
| `FFMPEG_THREADS` | `2` | Threads ffmpeg may use |
| `FFMPEG_MEMORY_MB` | `1024` | Memory at which a running ffmpeg is stopped |

Everything else is set in the dashboard: root folders, the device and mode of each, how long originals are kept, and whether hardlinked files may be fixed.

On NFS or SMB shares the kernel may not report file changes. Set `CHOKIDAR_USEPOLLING=1` to have the watcher poll instead. The nightly check finds anything the watcher missed either way.

## Defaults

- Port 3628, which spells DOCT on a phone keypad. Version 0.1.0 used 8787, which is Readarr's port.
- Originals are kept 14 days.
- New root folders start in "Ask before fixing". Nothing is fixed without a click. In "Fix automatically" the first 3 fixes of each problem still wait for one.
- The added track is Dolby Digital Plus at 640 kb/s for 5.1 (448 for 3 to 4 channels, 256 for stereo, 128 for mono). Sources with more than six channels are mixed down to 5.1. The original track stays as the next one.
- A commentary, a stereo downmix or a track in another language is never promoted to first.
- The preferred audio language of a root folder is English until you pick another from the list in its settings. A track tagged `fr`, `fre` or `fra` counts as French, and likewise for the other languages.
- A file has to sit unchanged for 7 days before it can be listed as untracked.
- One fix runs at a time.

## Good to know

- **Keep it on your LAN.** The login is new and has had no outside review. Don't put Doctarr on the open internet without a proxy you trust in front of it.
- After a fix, Plex and Jellyfin see a changed file and analyse it again. A track added at the front also shifts stream numbers, so an audio choice a user saved for that file can reset.
- Symlinks are not followed.
- Filters on the Issues page live in the URL, so a filtered view can be bookmarked.
- An update brings the database in `/config` up to date by itself. A database from a newer version is refused, so copy `/config` before you go back a version.

## API

Everything the dashboard does goes through the API. A script sends the key in an `X-Api-Key` header or an `apikey` query parameter. The key is under Settings, About. A signed-in browser is let in by its session cookie instead, and only from the dashboard's own pages.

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
GET    /api/v1/connection              POST, PUT /:id, DELETE /:id, GET /:id/check
POST   /api/v1/connection/test         { "kind": "radarr", "url": "http://radarr:7878", "key": "..." }
GET    /api/v1/untracked               ?again=true asks the apps afresh
POST   /api/v1/untracked/remove        { "items": [{ "path", "size", "changedAt" }] } as listed
GET    /api/v1/recyclebin              POST /restore, POST /delete with { "items": [{ "from", "id" }] }
GET    /api/v1/automatic               POST /:rule/approve { "ids": [1, 2] }, POST /:rule/resume, POST /:rule/reset
GET    /api/v1/notifier                POST, PUT /:id, DELETE /:id
POST   /api/v1/notifier/test           { "id": 1 } or { "service": "webhook", "fields": { "url": "..." } }
GET    /api/v1/config                  PUT
GET    /api/v1/account                 PUT { "email": "you@example.com" }
GET    /ws?apikey=...                  live events
GET    /ping
```

A root folder carries a `scan` field with `done` and `total` only while it is being scanned. In the overview, `fixable` counts fixes that can start now and `held` counts fixes that a report only folder keeps from running.

The conventions come from the arr apps: `/config`, `PUID` and `PGID`, root folders, a queue and a history.

## Development

Needs [Bun](https://bun.sh) and Docker.

```sh
bun install
docker compose -f compose.dev.yml up -d app   # API on :3628, with ffmpeg and mkvtoolnix
bun run --cwd web dev                         # dashboard on :5173, proxied to the API
bun run test                                  # the test suite, in the Linux container
bun run typecheck
```

`docker compose -f compose.dev.yml run --rm app bun test/seed.ts` builds a small demo library in the dev container's `/media`, with one file for each case the dashboard handles. The screenshots of Overview, an issue and Activity come from it.

The server is Bun, Fastify and `bun:sqlite`, with SQL written by hand. The dashboard is React, Vite, Tailwind and shadcn/ui. The generic parts come from libraries: Better Auth for the login, p-queue for the job queue, chokidar for watching, croner for the nightly check, mitt for the event bus, zod for validation, TanStack Query and Table, React Router, partysocket.

## What is tested

`bun run test` runs these inside the Linux image, against real files built with ffmpeg:

- The three rules and the five device profiles, including what must not be promoted to first.
- A fix from start to end: build, checks, swap, Recycling Bin, restore byte for byte, confirm, and a flag edit with its undo.
- Output that is corrupt, has re-encoded video or has lost a subtitle track is thrown away. A fix does not start without enough free space, on a file still being written, on a hardlinked file, or from a plan that no longer matches the file. The swap stops if the original changes while the fix runs.
- A crash after the build, between recycling the original and renaming the new file, and right after the swap, each followed by the repair at the next start.
- ffmpeg being stopped at its memory limit and on cancel.
- The API, the queue and the WebSocket end to end, report mode, ignoring an issue, the watcher, and serving the dashboard under a URL base.
- The login: signing in over plain http on a LAN address, behind an https proxy and under a URL base. An account can't be made from the browser. The password command makes the account and resets it, and a reset signs every browser out. Requests from another site are turned away, with the login on or off. Repeated wrong passwords are held off. An install from before the login keeps its API key.

- Connections: an address and key are tried before they are saved, the key is never sent back, and a wrong key, the wrong app and a dead address are each named. These run against a stand-in that answers like Radarr and Sonarr.
- The untracked list: a folder that isn't proven to be the app's lists nothing. Tracked files, hardlinks to them, subtitles, extras, new files and queued downloads are left out. A folder the app doesn't call unmapped is held back, a file tracked by either of two apps is tracked, and one silent app empties the list.
- Download folders: each download is one item, and a category folder is opened. One hardlinked elsewhere is marked linked, one the size of a tracked file is marked imported, and a queued one is left out, along with any folder that holds it. With no connection, a missing folder, or a folder inside a library, nothing is listed. A removed download goes to the download folder's own bin.
- Removing untracked things: a folder is renamed into its library's bin and comes back whole. A tracked film, a path outside every library, an item that changed and one an app picked up in the meantime are all left alone. Nothing moves while an app is silent. A thing isn't put back over something else, and is put back even when its folder has gone. A fix's original is put back from the same page. Deleting is for good, old removals are cleared, and a move cut short by a crash is settled at the next start.
- Automatic fixing: an automatic folder starts nothing until its first three fixes have an OK, and an OK only starts the fixes that were shown. After the three, the rest and any new file are fixed unasked, one at a time. Three failures in a row, a file that still has the problem after its fix, and putting an unasked fix back each pause the rule. A file whose fix was put back is left alone, a restart in the middle of a trial doesn't start a fourth, a fix without room waits, and folders that ask or report are never touched. With hours set, nothing is started unasked outside them, a window past midnight works, and a trial you start still runs. The clock in those tests is one the test sets. Run by hand: the image's clock follows `TZ`.
- Notifications: a webhook, an ntfy topic and an email are sent with the real Shoutrrr program, to a local web server and a local mail server that keep what they are given. Twelve hundred problems, a fix and a failure become one message, each notifier gets only what it asked for, and a message waits while a scan is running. Passwords and addresses are never sent back, and an error doesn't repeat them.

Checked by hand on the built image: running as a non-root user, a `docker kill` in the middle of a fix followed by a restart, static files and deep links with and without `URL_BASE`, and the arm64 build starting under emulation. Connections, the untracked list, a download folder, a removal and putting it back were run against Radarr 7.0.3 and Sonarr 4.0.20 in containers, with a handful of small files. For the login: `docker exec -it doctarr doctarr password` typed at a terminal, signing in over a LAN address with curl, and signing in with a browser on localhost with and without `URL_BASE`.

The dashboard was checked by hand in a browser: every screen and dialog at desktop width in the dark theme, and the main screens at phone width and in the light theme. It has no automated tests. Phone width means a narrow browser window on a computer. No real phone was used, so the bar's spacing around an iPhone's home indicator is unchecked, and so is adding Doctarr to a home screen. The file a phone reads for that is tested, and so are its icons.

Not tested:

- Real releases. Every test file is a few megabytes and built with ffmpeg. No Blu-ray remux, no DTS-HD MA, TrueHD Atmos or 7.1 track, and no file of tens of gigabytes has been through a fix.
- Real Dolby Vision and HDR10+ files. The check that their data is unchanged exists, but no test file carries any.
- A real Samsung TV. The profile comes from Samsung's published format support and one household's experience.
- An LG TV or a Roku. Those profiles come from LG's and Roku's own format lists and nothing else.
- A night with hours set for automatic fixing. The window is tested with a clock the test sets, and no real night has passed with it.
- The Recycling Bin clearing a fix's original once its time is up. The code is there, with no test. Clearing removed files is tested.
- Notifications to the real services. Discord, a mail provider such as Gmail, ntfy.sh, Gotify, Telegram and the rest were not sent to. Only the address each one is given was checked, and that a send over https from the image reaches a public web server. Mail over TLS wasn't tried, since the test mail server speaks plain SMTP.
- Automatic fixing on a real library. It has run on six small files end to end. The pauses and the wait for space were tested with fixes that were only written down, not run. A run of thousands of fixes over days has not been tried.
- Libraries on NFS or SMB.
- The untracked list and removals on a real library. They have only seen a few files in a test Radarr and Sonarr. A made-up library of 300 shows and 1,500 films listed in under a second on a local disk, but it has never seen thousands of real titles, a Radarr or Sonarr on Windows, or a library on a merged or network disk.
- The login behind a real reverse proxy, and in a browser at a LAN address. Both were only tried with hand-made requests.
- Large libraries. The biggest scan tried was 700 files, and the longest run of fixes was 122.
- arm64 hardware. The image was only run under emulation.

## Not yet

Planned next: choosing which problems a folder fixes by itself, bulk selection and saved views on the Issues page, and a command palette.

## AI disclosure

Most of the code in this repository was written by an AI coding assistant, Claude Code, to my brief and under my direction. I'm saying so because Doctarr rewrites files you care about. It is beta software. Read [What is tested](#what-is-tested), fix one file before you fix a library, and keep a backup of anything you can't replace.

## Licence

[MIT](LICENSE)
