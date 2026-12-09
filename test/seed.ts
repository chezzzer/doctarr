// Fills /media with a small demo library for working on the dashboard: files each rule fires on,
// one long enough to watch a fix run, one that fails its checks, one that is hardlinked, and healthy ones.
//
//   docker compose -f compose.dev.yml run --rm app bun test/seed.ts
import { copyFile, link, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { type Audio, age, exists, fixture, truncate } from "./fixtures.ts"

const media = process.argv[2] ?? "/media"

async function place(source: string, ...parts: string[]) {
  const path = join(media, ...parts)
  if (await exists(path)) return path
  await mkdir(dirname(path), { recursive: true })
  await copyFile(source, path)
  await age(path)
  return path
}

const movie = (source: string, title: string, extension = "mkv") => place(source, "Movies", title, `${title}.${extension}`)

const lossless: Audio = { codec: "truehd", default: true, title: "TrueHD 5.1" }
const subs = { subtitles: true, chapters: true }

console.log("Building fixtures (the long one takes a few minutes)")

const healthy = await fixture("seed-eac3", [{ codec: "eac3", default: true }], subs)
const stereo = await fixture("seed-aac", [{ codec: "aac", channels: 2, default: true }])
const truehd = await fixture("seed-truehd", [lossless], subs)
const long = await fixture("seed-truehd-long", [lossless], { ...subs, seconds: 5400 })
const reorder = await fixture("seed-truehd-eac3", [lossless, { codec: "eac3", title: "Dolby Digital Plus 5.1" }], subs)
const flags = await fixture("seed-eac3-truehd", [{ codec: "eac3" }, lossless], subs)
const dts = await fixture("seed-dts", [{ codec: "dts", default: true }], subs)
const french = await fixture("seed-french", [{ codec: "ac3", language: "fra", default: true }])
const mp4 = await fixture("seed-dts-mp4", [{ codec: "dts", default: true }], { container: "mp4" })

await movie(long, "The Long Harbour (2019)")
await movie(truehd, "Winter Signal (2020)")
await movie(reorder, "Glass Orchard (2021)")
await movie(flags, "Northbound (2018)")
await movie(dts, "Quiet Machines (2022)")
await movie(french, "Sel et Fer (2017)")
await movie(mp4, "Paper Lanterns (2020)", "mp4")

// Cut short, so the fix builds a file that fails its checks.
const broken = join(media, "Movies", "Broken Reel (2016)", "Broken Reel (2016).mkv")
if (!(await exists(broken))) {
  await movie(truehd, "Broken Reel (2016)")
  await truncate(broken, 0.6)
  await age(broken)
}

// Hardlinked the way a file still being seeded is.
const seeding = await place(truehd, "Downloads", "Twin.Rivers.2015.1080p.TrueHD.mkv")
const linked = join(media, "Movies", "Twin Rivers (2015)", "Twin Rivers (2015).mkv")
if (!(await exists(linked))) {
  await mkdir(dirname(linked), { recursive: true })
  await link(seeding, linked)
}

for (const title of ["Morning Shift (2014)", "Low Tide (2013)", "Harvest Line (2012)", "Night Ferry (2011)", "Copper Sky (2010)", "The Understudy (2009)"]) {
  await movie(healthy, title)
}
for (const title of ["Small Hours (2008)", "Field Notes (2007)", "Second Wind (2006)"]) await movie(stereo, title)

const episodes = [healthy, healthy, healthy, stereo, truehd, reorder, healthy, dts]
for (const [index, source] of episodes.entries()) {
  const number = String(index + 1).padStart(2, "0")
  await place(source, "TV", "Signal Hill", "Season 01", `Signal Hill - S01E${number}.mkv`)
}

console.log(`Demo library ready in ${media}`)
