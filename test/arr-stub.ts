// A stand-in for Radarr or Sonarr that answers the way the real ones do. The shapes were copied from
// Radarr 7.0.3 and Sonarr 4.0.20 and cut down to the fields Doctarr reads, plus a few it must ignore.
type Movie = { folder: string; file?: string }
type Show = { folder: string; files: string[] }
type Stub = {
  kind: "radarr" | "sonarr"
  key?: string
  // The library folders, as the app names them.
  roots: string[]
  movies?: Movie[]
  shows?: Show[]
  // Folders the app says it has no title for. Left out, the app doesn't say.
  unmapped?: string[]
  queue?: { title: string; outputPath?: string }[]
  // Answers every request this way instead, to play a broken or wrong server.
  broken?: () => Response
}

const name = (path: string) => path.split("/").at(-1)!

export function stubArr(stub: Stub) {
  const key = stub.key ?? "stub-key"
  const requests: string[] = []
  const state = { ...stub }

  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requests.push(url.pathname + url.search)
      if (state.broken) return state.broken()
      if (request.headers.get("x-api-key") !== key) return Response.json({ error: "Unauthorized" }, { status: 401 })
      const path = url.pathname.replace("/api/v3", "")

      if (path === "/system/status") {
        return Response.json({ appName: state.kind === "radarr" ? "Radarr" : "Sonarr", instanceName: "Stub", version: "9.9.9.1", urlBase: "", authentication: "forms" })
      }
      if (path.startsWith("/rootfolder")) {
        const all = state.roots.map((root, index) => ({
          id: index + 1,
          path: root,
          accessible: true,
          freeSpace: 1_000_000_000,
          ...(state.unmapped && {
            unmappedFolders: state.unmapped.filter((folder) => folder.startsWith(`${root}/`)).map((folder) => ({ name: name(folder), path: folder, relativePath: name(folder) })),
          }),
        }))
        if (path === "/rootfolder") return Response.json(all)
        const one = all[Number(path.split("/")[2]) - 1]
        return one ? Response.json(one) : Response.json({ message: "NotFound" }, { status: 404 })
      }
      if (path === "/queue") {
        const size = Number(url.searchParams.get("pageSize"))
        const page = Number(url.searchParams.get("page"))
        const all = state.queue ?? []
        const records = all.slice((page - 1) * size, page * size).map((item, index) => ({ id: index + 1, status: "completed", trackedDownloadState: "importPending", ...item }))
        return Response.json({ page, pageSize: size, sortKey: "timeleft", sortDirection: "descending", totalRecords: all.length, records })
      }
      if (path === "/movie") {
        return Response.json(
          (state.movies ?? []).map((movie, index) => ({
            id: index + 1,
            title: `Film ${index + 1}`,
            year: 2000 + index,
            path: movie.folder,
            folderName: movie.folder,
            rootFolderPath: state.roots.find((root) => movie.folder.startsWith(`${root}/`)),
            hasFile: !!movie.file,
            movieFileId: movie.file ? index + 1 : 0,
            ...(movie.file && { movieFile: { id: index + 1, movieId: index + 1, relativePath: name(movie.file), path: movie.file, size: 1000 } }),
          })),
        )
      }
      if (path === "/series") {
        return Response.json(
          (state.shows ?? []).map((show, index) => ({ id: index + 1, title: `Show ${index + 1}`, path: show.folder, seasonFolder: true, statistics: { episodeFileCount: show.files.length } })),
        )
      }
      if (path === "/episodefile") {
        const show = (state.shows ?? [])[Number(url.searchParams.get("seriesId")) - 1]
        return Response.json((show?.files ?? []).map((file, index) => ({ id: index + 1, seriesId: 1, seasonNumber: 1, relativePath: name(file), path: file, size: 1000 })))
      }
      return Response.json({ message: "NotFound" }, { status: 404 })
    },
  })

  return { url: `http://127.0.0.1:${server.port}`, key, requests, state, stop: () => server.stop(true) }
}
