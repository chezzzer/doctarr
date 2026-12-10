import { useQuery } from "@tanstack/react-query"
import {
  type ColumnFiltersState,
  type PaginationState,
  type SortingState,
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_arrHas,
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
import type { UntrackedFolder, UntrackedItem } from "@server/api/types.ts"
import { MagnifyingGlassIcon } from "@phosphor-icons/react"
import { useMemo, useState } from "react"
import { Link, useNavigate } from "react-router"
import { toast } from "sonner"
import { Facet, SortHead, type Option } from "@/components/table-parts"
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
import { ago, bytes, count } from "@/lib/format"
import { useNow } from "@/lib/now"
import { connectionsQuery, settingsQuery, untrackedQuery, useCheckUntracked, useRemoveUntracked } from "@/lib/queries"

type Kind = "folder" | "extra" | "loose" | "download" | "imported" | "linked"
type Row = UntrackedItem & { what: Kind; where: string }

const kinds: Record<Kind, string> = { folder: "Folder", extra: "Extra video", loose: "Loose video", download: "Download", imported: "Imported download", linked: "Linked download" }
// What the second line under a download's kind says about it.
const about: Partial<Record<Kind, string>> = { download: "Not in a library", imported: "A copy is in a library", linked: "Frees no space" }

function kindOf(item: UntrackedItem): Kind {
  if (item.from === "downloads") return item.copy ? "linked" : item.imported ? "imported" : "download"
  return item.kind === "folder" ? "folder" : item.inside ? "extra" : "loose"
}

const features = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns: { arrHas: filterFn_arrHas, includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text, basic: sortFn_basic },
})

const helper = createColumnHelper<typeof features, Row>()

const columns = helper.columns([
  helper.accessor("path", { id: "name", sortFn: "alphanumeric" }),
  helper.accessor("what", { filterFn: "arrHas", sortFn: "text" }),
  helper.accessor("root", { filterFn: "arrHas" }),
  helper.accessor("size", { sortFn: "basic" }),
  helper.accessor("changedAt", { sortFn: "basic" }),
])

const none: Row[] = []
const last = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path
const apps = (folder: UntrackedFolder) => folder.apps.map((app) => app.name).join(" and ")

// Why a folder the apps keep has nothing listed, or what was left out of its list.
function Notes({ folders, days }: { folders: UntrackedFolder[]; days: number }) {
  const lines = folders.flatMap((folder) => {
    const name = folder.path ?? folder.apps[0]?.remote ?? ""
    return [
      folder.problem && `${folder.problem}`,
      folder.held > 0 && `${count(folder.held, "folder")} left out. ${apps(folder)} ${folder.apps.length === 1 ? "doesn't" : "don't"} call ${folder.held === 1 ? "it" : "them"} unmapped.`,
      folder.recent > 0 && `${count(folder.recent, "item")} left out. ${folder.recent === 1 ? "It" : "They"} changed in the last ${count(days, "day")} or ${folder.recent === 1 ? "is" : "are"} still in a queue.`,
    ]
      .filter((line) => typeof line === "string")
      .map((line) => ({ name, line }))
  })
  if (!lines.length) return null
  return (
    <ul className="flex flex-col gap-1 text-muted-foreground">
      {lines.map(({ name, line }) => (
        <li key={name + line}>
          <code className="font-mono text-[0.6875rem] text-foreground">{name}</code> {line}
        </li>
      ))}
    </ul>
  )
}

export function Untracked() {
  useNow()
  const { data: list } = useQuery(untrackedQuery)
  const { data: connections } = useQuery(connectionsQuery)
  const { data: settings } = useQuery(settingsQuery)
  const check = useCheckUntracked()
  const remove = useRemoveUntracked()
  const navigate = useNavigate()
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [search, setSearch] = useState("")
  const [sorting, setSorting] = useState<SortingState>([{ id: "size", desc: true }])
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 50 })
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])

  const rows = useMemo(() => {
    if (!list) return none
    return list.items.map((item): Row => {
      const inside = item.path.slice(item.root.length + 1).split("/").slice(0, -1)
      return { ...item, what: kindOf(item), where: [last(item.root), ...inside].join(" / ") }
    })
  }, [list])

  const table = useTable({
    features,
    columns,
    data: rows,
    state: { sorting, pagination, columnFilters, globalFilter: search },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    globalFilterFn: "includesString",
    getColumnCanGlobalFilter: (column) => column.id === "name",
    autoResetPageIndex: false,
    enableSortingRemoval: false,
  })

  const pages = table.getPageCount()
  if (pagination.pageIndex > 0 && pagination.pageIndex >= pages) setPagination({ ...pagination, pageIndex: Math.max(0, pages - 1) })

  const options = useMemo(() => {
    const tally = (pick: (row: Row) => string) => rows.reduce((counts, row) => counts.set(pick(row), (counts.get(pick(row)) ?? 0) + 1), new Map<string, number>())
    const build = (counts: Map<string, number>, label: (value: string) => string): Option[] => [...counts].map(([value, total]) => ({ value, label: label(value), count: total }))
    return { root: build(tally((row) => row.root), last), what: build(tally((row) => row.what), (value) => kinds[value as Kind]) }
  }, [rows])

  const selected = (id: string) => (columnFilters.find((filter) => filter.id === id)?.value as string[] | undefined) ?? []
  function filter(id: string, value: string[]) {
    setColumnFilters((current) => [...current.filter((entry) => entry.id !== id), ...(value.length ? [{ id, value }] : [])])
    setPagination((current) => ({ ...current, pageIndex: 0 }))
  }

  const shown = table.getRowModel().rows
  const matching = table.getFilteredRowModel().rows
  const filtered = columnFilters.length > 0 || search !== ""
  const total = matching.reduce((sum, row) => sum + row.original.size, 0)

  // Only what is still listed counts as chosen, so a refreshed list can't leave something ticked out of sight.
  const picked = rows.filter((row) => chosen.has(row.path))
  const pickedBytes = picked.reduce((sum, row) => sum + row.size, 0)
  // Choosing everything leaves linked downloads out: removing one frees nothing and may stop a torrent seeding.
  const pickable = matching.filter((row) => row.original.what !== "linked").map((row) => row.original.path)
  const allPicked = pickable.length > 0 && pickable.every((path) => chosen.has(path))

  function toggle(paths: string[], on: boolean) {
    setChosen((current) => {
      const next = new Set(current)
      for (const path of paths) {
        if (on) next.add(path)
        else next.delete(path)
      }
      return next
    })
  }

  function moveToBin() {
    remove.mutate(
      { items: picked.map(({ path, size, changedAt }) => ({ path, size, changedAt })) },
      {
        onSuccess({ removed, skipped }) {
          setChosen(new Set())
          if (removed.length) {
            toast.success(`Moved ${removed.length === 1 ? removed[0]!.name : count(removed.length, "item")} to the Recycling Bin`, {
              action: { label: "Open the bin", onClick: () => navigate("/recyclebin") },
            })
          }
          if (skipped.length) toast.warning(skipped.length === 1 ? `Left ${skipped[0]!.name} where it is` : `Left ${count(skipped.length, "item")} where they are`, { description: skipped[0]!.reason })
        },
      },
    )
  }

  if (connections?.length === 0) {
    return (
      <div className="flex flex-col gap-5">
        <h1 className="text-xl font-semibold tracking-tight">Untracked</h1>
        <div className="flex flex-col items-center gap-3 border-y py-10 text-center">
          <p className="text-muted-foreground">Connect Radarr or Sonarr to list what's in your library that they don't track.</p>
          <Button nativeButton={false} render={<Link to="/settings" />}>
            Add a connection
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Untracked</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={!list || check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? "Checking" : "Check again"}
          </Button>
          {picked.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger render={<Button disabled={remove.isPending} />}>Move {picked.length.toLocaleString()} to the Recycling Bin</AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Move {picked.length === 1 ? picked[0]!.name : count(picked.length, "item")} to the Recycling Bin?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {bytes(pickedBytes)} leaves your library. It waits in the Recycling Bin for {count(settings?.recycleDays ?? 14, "day")} and is then deleted. Until then you can put it back.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Leave {picked.length === 1 ? "it" : "them"}</AlertDialogCancel>
                  <AlertDialogAction onClick={moveToBin}>Move to the Recycling Bin</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </header>

      {list?.problem && (
        <p role="alert" className="text-destructive">
          {list.problem}
        </p>
      )}

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1 sm:max-w-xs">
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
          {options.root.length > 1 && <Facet title="Folder" options={options.root} selected={selected("root")} onChange={(next) => filter("root", next)} />}
          {options.what.length > 1 && <Facet title="Kind" options={options.what} selected={selected("what")} onChange={(next) => filter("what", next)} />}
        </div>
      )}

      {!list ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        !list.problem && <p className="border-y py-10 text-center text-muted-foreground">{filtered ? "Nothing matches." : list.folders.some((folder) => folder.recent || folder.held) ? "Nothing to list yet." : "Nothing untracked."}</p>
      ) : (
        <Table className="table-fixed border-y">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-7 px-0">
                <Checkbox
                  aria-label="Choose everything listed"
                  checked={allPicked}
                  disabled={pickable.length === 0}
                  onCheckedChange={(on) => toggle(on ? pickable : matching.map((row) => row.original.path), on)}
                />
              </TableHead>
              <SortHead column={table.getColumn("name")} className="pl-0">
                Name
              </SortHead>
              <SortHead column={table.getColumn("what")} className="hidden w-[18%] md:table-cell">
                Kind
              </SortHead>
              <SortHead column={table.getColumn("size")} className="w-24 text-right">
                Size
              </SortHead>
              <SortHead column={table.getColumn("changedAt")} className="hidden w-28 pr-0 text-right sm:table-cell">
                Changed
              </SortHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map(({ original: row }) => (
              <TableRow key={row.path} data-state={chosen.has(row.path) ? "selected" : undefined} onClick={() => toggle([row.path], !chosen.has(row.path))} className="cursor-pointer">
                <TableCell className="px-0">
                  <Checkbox aria-label={`Choose ${row.name}`} checked={chosen.has(row.path)} onClick={(event) => event.stopPropagation()} onCheckedChange={(on) => toggle([row.path], on)} />
                </TableCell>
                <TableCell className="pl-0 whitespace-normal">
                  <span className="block font-medium break-words">{row.name}</span>
                  <span className="block truncate text-muted-foreground">{row.where}</span>
                  <span className="block text-muted-foreground md:hidden">{kinds[row.what]}</span>
                </TableCell>
                <TableCell className="hidden whitespace-normal md:table-cell">
                  {kinds[row.what]}
                  {row.what === "folder" && <span className="block text-muted-foreground">{row.files ? count(row.files, "file") : "Empty"}</span>}
                  {about[row.what] && <span className="block text-muted-foreground">{about[row.what]}</span>}
                </TableCell>
                <TableCell className="text-right text-muted-foreground tabular-nums">{bytes(row.size)}</TableCell>
                <TableCell className="hidden pr-0 text-right text-muted-foreground sm:table-cell">{ago(row.changedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {list && matching.length > 0 && (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span>
            {filtered ? `${matching.length.toLocaleString()} of ${count(rows.length, "item")}` : count(rows.length, "item")}, {bytes(total)}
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

      {list && <Notes folders={list.folders} days={settings?.untrackedDays ?? 7} />}
    </div>
  )
}
