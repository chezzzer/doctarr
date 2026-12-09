import { useQuery } from "@tanstack/react-query"
import { ArrowBendLeftUpIcon, FolderIcon, PlusIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { browseQuery } from "@/lib/queries"

type Props = { taken: string[]; onPick: (path: string) => void }

const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

// Walks the folders the container can see. A folder that is, holds or sits inside a chosen one can't be picked.
export function FolderBrowser({ taken, onPick }: Props) {
  const [path, setPath] = useState<string>()
  const { data, isPending, error } = useQuery(browseQuery(path))
  const free = (candidate: string) => candidate !== "/" && !taken.some((chosen) => overlaps(chosen, candidate))

  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2">
        <Button variant="ghost" size="icon-sm" disabled={!data?.parent} onClick={() => setPath(data?.parent)} aria-label="Up one folder">
          <ArrowBendLeftUpIcon />
        </Button>
        <code className="min-w-0 flex-1 truncate font-mono text-xs">{data?.path ?? path ?? "/"}</code>
        <Button size="sm" disabled={!data || !free(data.path)} onClick={() => data && onPick(data.path)}>
          <PlusIcon data-icon="inline-start" />
          Add this folder
        </Button>
      </div>
      <ScrollArea className="h-56">
        {isPending && (
          <div className="flex flex-col gap-2 p-3">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-5 w-32" />
          </div>
        )}
        {error && <p className="p-3 text-destructive">{error.message}</p>}
        {data && !data.directories.length && <p className="p-3 text-muted-foreground">No folders in here.</p>}
        <ul className="p-1">
          {data?.directories.map((directory) => (
            <li key={directory.path} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPath(directory.path)}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <FolderIcon weight="fill" className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{directory.name}</span>
              </button>
              <Button variant="ghost" size="sm" disabled={!free(directory.path)} onClick={() => onPick(directory.path)} aria-label={`Add ${directory.name}`}>
                Add
              </Button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </div>
  )
}
