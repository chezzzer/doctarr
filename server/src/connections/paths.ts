import { join } from "node:path"

// Another app may run on Windows or see the library under a different folder, so its paths are compared piece by piece.
export const pieces = (path: string) => path.split(/[\\/]+/).filter(Boolean)

// The part of `path` below `root`, or nothing when it isn't inside it.
export function below(root: string, path: string) {
  const outer = pieces(root)
  const inner = pieces(path)
  if (inner.length <= outer.length || outer.some((piece, index) => piece !== inner[index])) return undefined
  return inner.slice(outer.length)
}

// Where a path from another app's folder is under a local folder that holds the same files.
export function localPath(remoteRoot: string, local: string, path: string) {
  const rest = below(remoteRoot, path)
  return rest && join(local, ...rest)
}

export const lastPiece = (path: string) => pieces(path).at(-1) ?? ""
