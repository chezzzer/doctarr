import { useQuery } from "@tanstack/react-query"
import {
  type PaginationState,
  type SortingState,
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table"
import type { BinItem } from "@server/api/types.ts"
import { MagnifyingGlassIcon } from "@phosphor-icons/react"
import { useState } from "react"
import { Link } from "react-router"
import { toast } from "sonner"
import { SortHead } from "@/components/table-parts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { bytes, count, until } from "@/lib/format"
import { useNow } from "@/lib/now"
import { recycleBinQuery, useBinAction } from "@/lib/queries"

const features = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text, basic: sortFn_basic },
})

const helper = createColumnHelper<typeof features, BinItem>()

const columns = helper.columns([
  helper.accessor("path", { id: "name", sortFn: "alphanumeric" }),
  helper.accessor("from", { sortFn: "text" }),
  helper.accessor("size", { sortFn: "basic" }),
  helper.accessor("expiresAt", { sortFn: "basic" }),
])

const none: BinItem[] = []
const keyOf = (item: BinItem) => `${item.from}-${item.id}`
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/")

export function RecycleBin() {
  const now = useNow()
  const { data: bin } = useQuery(recycleBinQuery)
  const restore = useBinAction("restore")
  const remove = useBinAction("delete")
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [search, setSearch] = useState("")
  const [sorting, setSorting] = useState<SortingState>([{ id: "expiresAt", desc: false }])
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 50 })

  const items = bin?.items ?? none
  const table = useTable({
    features,
    columns,
    data: items,
    state: { sorting, pagination, globalFilter: search },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    globalFilterFn: "includesString",
    getColumnCanGlobalFilter: (column) => column.id === "name",
    autoResetPageIndex: false,
    enableSortingRemoval: false,
  })

  const pages = table.getPageCount()
  if (pagination.pageIndex > 0 && pagination.pageIndex >= pages) setPagination({ ...pagination, pageIndex: Math.max(0, pages - 1) })

  const shown = table.getRowModel().rows
  const matching = table.getFilteredRowModel().rows
  const picked = items.filter((item) => chosen.has(keyOf(item)))
  const pickedBytes = picked.reduce((sum, item) => sum + item.size, 0)
  const allPicked = matching.length > 0 && matching.every((row) => chosen.has(keyOf(row.original)))
  const busy = restore.isPending || remove.isPending
  const them = picked.length === 1 ? picked[0]!.name : count(picked.length, "item")

  function toggle(keys: string[], on: boolean) {
    setChosen((current) => {
      const next = new Set(current)
      for (const key of keys) {
        if (on) next.add(key)
        else next.delete(key)
      }
      return next
    })
  }

  function act(action: typeof restore, done: string) {
    action.mutate(
      { items: picked.map(({ from, id }) => ({ from, id })) },
      {
        onSuccess({ done: finished, failed }) {
          setChosen(new Set())
          if (finished) toast.success(`${done} ${finished === 1 && picked.length === 1 ? picked[0]!.name : count(finished, "item")}`)
          if (failed.length) toast.warning(failed.length === 1 ? failed[0]!.reason : `${count(failed.length, "item")} stayed in the bin`, { description: failed.length > 1 ? failed[0]!.reason : undefined })
        },
      },
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Recycling Bin</h1>
        {picked.length > 0 && (
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={busy} onClick={() => act(restore, "Put back")}>
              Put {picked.length.toLocaleString()} back
            </Button>
            <AlertDialog>
              <AlertDialogTrigger render={<Button variant="destructive" disabled={busy} />}>Delete {picked.length.toLocaleString()} now</AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {them} for good?</AlertDialogTitle>
                  <AlertDialogDescription>{bytes(pickedBytes)} is deleted from the disk. It can't be put back after this.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep {picked.length === 1 ? "it" : "them"}</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => act(remove, "Deleted")}>
                    Delete for good
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
      </header>

      {items.length > 0 && (
        <div className="relative sm:max-w-xs">
          <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPagination((current) => ({ ...current, pageIndex: 0 }))
            }}
            placeholder="Search names"
            aria-label="Search names"
            className="pl-7"
          />
        </div>
      )}

      {!bin ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="border-y py-10 text-center text-muted-foreground">{search ? "Nothing matches." : `Empty. Originals and removed files wait here ${count(bin.days, "day")}.`}</p>
      ) : (
        <Table className="table-fixed border-y">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-7 px-0">
                <Checkbox
                  aria-label="Choose everything listed"
                  checked={allPicked}
                  onCheckedChange={(on) => toggle(matching.map((row) => keyOf(row.original)), on)}
                />
              </TableHead>
              <SortHead column={table.getColumn("name")} className="pl-0">
                Name
              </SortHead>
              <SortHead column={table.getColumn("from")} className="hidden w-[18%] md:table-cell">
                Here because
              </SortHead>
              <SortHead column={table.getColumn("size")} className="w-24 text-right">
                Size
              </SortHead>
              <SortHead column={table.getColumn("expiresAt")} className="hidden w-28 pr-0 text-right sm:table-cell">
                Deleted in
              </SortHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map(({ original: item }) => {
              const key = keyOf(item)
              return (
                <TableRow key={key} data-state={chosen.has(key) ? "selected" : undefined} onClick={() => toggle([key], !chosen.has(key))} className="cursor-pointer">
                  <TableCell className="px-0">
                    <Checkbox aria-label={`Choose ${item.name}`} checked={chosen.has(key)} onClick={(event) => event.stopPropagation()} onCheckedChange={(on) => toggle([key], on)} />
                  </TableCell>
                  <TableCell className="pl-0 whitespace-normal">
                    <span className="block font-medium break-words">{item.name}</span>
                    <span className="block truncate text-muted-foreground">{folderOf(item.path)}</span>
                    <span className="block text-muted-foreground sm:hidden">{item.expiresAt > now ? `Deleted in ${until(item.expiresAt)}` : "Deleted tonight"}</span>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal md:table-cell">
                    {item.from === "fix" ? (
                      <Link to={`/activity?job=${item.id}`} onClick={(event) => event.stopPropagation()} className="underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none">
                        A fix replaced it
                      </Link>
                    ) : (
                      "It was untracked"
                    )}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground tabular-nums">{bytes(item.size)}</TableCell>
                  <TableCell className="hidden pr-0 text-right text-muted-foreground sm:table-cell">{item.expiresAt > now ? until(item.expiresAt) : "Tonight"}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}

      {bin && matching.length > 0 && (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span>
            {count(items.length, "item")}, {bytes(bin.bytes)}
          </span>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <span className="tabular-nums">
                Page {pagination.pageIndex + 1} of {pages}
              </span>
              <Button variant="outline" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>
                Previous
              </Button>
              <Button variant="outline" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
                Next
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
