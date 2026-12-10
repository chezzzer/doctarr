import { extname } from "node:path"

const media = new Set([".mkv", ".mp4", ".m4v", ".mov", ".avi", ".wmv", ".ts", ".m2ts", ".webm", ".mpg", ".mpeg"])

// Whether a file is a video by its name.
export const isMedia = (name: string) => media.has(extname(name).toLowerCase())
