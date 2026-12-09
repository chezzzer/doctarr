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
import type { Issue, Severity } from "@server/api/types.ts"
import { CaretDownIcon, CaretUpIcon, FunnelSimpleIcon, MagnifyingGlassIcon, SealCheckIcon, XIcon } from "@phosphor-icons/react"
import { useMemo, useState } from "react"
import { useSearchParams } from "react-router"
import { IssueSheet } from "@/components/issue-sheet"
import { SeverityIcon, severityNames } from "@/components/severity"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { bytes, count } from "@/lib/format"
import { issuesQuery, rootFoldersQuery, rulesQuery } from "@/lib/queries"

type Fix = "fixable" | "fixing" | "failed" | "none"
type Row = Issue & { folder: string; fix: Fix }

const fixNames: Record<Fix, string> = { fixable: "Can be fixed", fixing: "Being fixed", failed: "Fix failed", none: "Left alone" }
const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2 }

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
  helper.accessor("severity", { filterFn: "arrHas", sortFn: (a, b) => rank[a.original.severity] - rank[b.original.severity] }),
  helper.accessor("path", { id: "file", sortFn: "alphanumeric" }),
  helper.accessor("title", { sortFn: "text" }),
  helper.accessor((row) => String(row.rootFolderId), { id: "folder", filterFn: "arrHas" }),
  helper.accessor("rule", { filterFn: "arrHas" }),
  helper.accessor("fix", { filterFn: "arrHas" }),
  helper.accessor("size", { sortFn: "basic" }),
])

const facets = ["folder", "rule", "severity", "fix"] as const
const none: Row[] = []

type Option = { value: string; label: string; count: number }

function Facet({ title, options, selected, onChange }: { title: string; options: Option[]; selected: string[]; onChange: (next: string[]) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <FunnelSimpleIcon data-icon="inline-start" />
        {title}
        {selected.length > 0 && <Badge variant="secondary">{selected.length}</Badge>}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-56">
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={selected.includes(option.value)}
            onCheckedChange={(checked) => onChange(checked ? [...selected, option.value] : selected.filter((value) => value !== option.value))}
          >
            <span className="flex-1">{option.label}</span>
            <span className="text-muted-foreground tabular-nums">{option.count.toLocaleString()}</span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FixBadge({ row }: { row: Row }) {
  if (row.fix === "fixing") {
    return (
      <Badge variant="outline">
        {row.job?.status === "running" && <Spinner />}
        {row.job?.status === "running" ? "Fixing" : "Queued"}
      </Badge>
    )
  }
  if (row.fix === "fixable") return <Badge variant="secondary">Can be fixed</Badge>
  if (row.fix === "failed") return <Badge variant="destructive">Fix failed</Badge>
  return <span className="text-muted-foreground">{row.blocked ? "Hardlinked" : row.fixable ? "Report only" : "No fix"}</span>
}

type Sortable = { getIsSorted: () => false | "asc" | "desc"; getToggleSortingHandler: () => undefined | ((event: unknown) => void) }

function SortHead({ column, children, className }: { column?: Sortable; children: React.ReactNode; className?: string }) {
  const direction = column?.getIsSorted()
  return (
    <TableHead className={className} aria-sort={direction ? (direction === "asc" ? "ascending" : "descending") : undefined}>
      <button
        type="button"
        onClick={column?.getToggleSortingHandler()}
        className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {children}
        {direction === "asc" && <CaretUpIcon weight="bold" className="size-3" />}
        {direction === "desc" && <CaretDownIcon weight="bold" className="size-3" />}
      </button>
    </TableHead>
  )
}

export function Issues() {
  const { data: issues } = useQuery(issuesQuery)
  const { data: folders } = useQuery(rootFoldersQuery)
  const { data: rules } = useQuery(rulesQuery)
  const [params, setParams] = useSearchParams()
  const [sorting, setSorting] = useState<SortingState>([{ id: "severity", desc: false }])
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 50 })

  const status = params.get("show") === "ignored" ? "ignored" : "open"
  const search = params.get("q") ?? ""
  const selected = (key: string) => params.get(key)?.split(",").filter(Boolean) ?? []
  const open = params.get("issue") ? Number(params.get("issue")) : undefined

  // Filters live in the address bar, so a filtered view can be bookmarked or sent to someone.
  function change(key: string, value: string | undefined) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      },
      { replace: key !== "issue" },
    )
    if (key !== "issue") setPagination((current) => ({ ...current, pageIndex: 0 }))
  }

  const all = useMemo(() => {
    if (!issues) return none
    const byId = new Map(folders?.map((folder) => [folder.id, folder]))
    return issues.map((issue): Row => {
      const folder = byId.get(issue.rootFolderId)
      const able = issue.fixable && !issue.blocked && folder?.mode === "ask"
      const fix: Fix = issue.job ? "fixing" : !able ? "none" : issue.failedJob ? "failed" : "fixable"
      return { ...issue, folder: folder?.name ?? "", fix }
    })
  }, [issues, folders])

  const rows = useMemo(() => all.filter((row) => row.status === status), [all, status])
  const ignored = all.length - all.filter((row) => row.status === "open").length

  const filterKey = facets.map((key) => params.get(key) ?? "").join("|")
  const columnFilters = useMemo<ColumnFiltersState>(
    () => facets.map((id) => ({ id, value: params.get(id)?.split(",").filter(Boolean) ?? [] })).filter((filter) => filter.value.length),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filterKey],
  )

  const table = useTable({
    features,
    columns,
    data: rows,
    state: { sorting, pagination, columnFilters, globalFilter: search },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    globalFilterFn: "includesString",
    getColumnCanGlobalFilter: (column) => column.id === "file" || column.id === "title",
    autoResetPageIndex: false,
    enableSortingRemoval: false,
  })

  // A fix or a filter can empty the page being looked at, so step back to the last page that has rows.
  const pages = table.getPageCount()
  if (pagination.pageIndex > 0 && pagination.pageIndex >= pages) setPagination({ ...pagination, pageIndex: Math.max(0, pages - 1) })

  const options = useMemo(() => {
    const tally = (pick: (row: Row) => string) => rows.reduce((counts, row) => counts.set(pick(row), (counts.get(pick(row)) ?? 0) + 1), new Map<string, number>())
    const build = (counts: Map<string, number>, label: (value: string) => string, order?: string[]): Option[] =>
      (order ?? [...counts.keys()]).filter((value) => counts.has(value)).map((value) => ({ value, label: label(value), count: counts.get(value)! }))
    return {
      folder: build(tally((row) => String(row.rootFolderId)), (value) => folders?.find((folder) => String(folder.id) === value)?.name ?? value),
      rule: build(tally((row) => row.rule), (value) => rules?.find((rule) => rule.id === value)?.name ?? value),
      severity: build(tally((row) => row.severity), (value) => severityNames[value as Severity], ["error", "warning", "info"]),
      fix: build(tally((row) => row.fix), (value) => fixNames[value as Fix], ["fixable", "fixing", "failed", "none"]),
    }
  }, [rows, folders, rules])

  const shown = table.getRowModel().rows
  const matching = table.getFilteredRowModel().rows.length
  const filtered = columnFilters.length > 0 || search !== ""

  function clear() {
    setParams((current) => {
      const next = new URLSearchParams()
      if (current.get("show")) next.set("show", current.get("show")!)
      return next
    }, { replace: true })
    setPagination((current) => ({ ...current, pageIndex: 0 }))
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(event) => change("q", event.target.value)} placeholder="Search files" aria-label="Search files" className="pl-7" />
        </div>
        <Facet title="Root folder" options={options.folder} selected={selected("folder")} onChange={(next) => change("folder", next.join(","))} />
        <Facet title="Problem" options={options.rule} selected={selected("rule")} onChange={(next) => change("rule", next.join(","))} />
        <Facet title="Severity" options={options.severity} selected={selected("severity")} onChange={(next) => change("severity", next.join(","))} />
        <Facet title="Fix" options={options.fix} selected={selected("fix")} onChange={(next) => change("fix", next.join(","))} />
        {filtered && (
          <Button variant="ghost" onClick={clear}>
            <XIcon data-icon="inline-start" />
            Clear
          </Button>
        )}
        <Tabs value={status} onValueChange={(value) => change("show", value === "ignored" ? "ignored" : undefined)} className="ml-auto">
          <TabsList>
            <TabsTrigger value="open">Open</TabsTrigger>
            <TabsTrigger value="ignored">Ignored{ignored > 0 && ` (${ignored})`}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {!issues ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">{filtered ? <FunnelSimpleIcon /> : <SealCheckIcon />}</EmptyMedia>
            <EmptyTitle>{filtered ? "No issues match" : status === "ignored" ? "Nothing is ignored" : "No issues"}</EmptyTitle>
            <EmptyDescription>
              {filtered
                ? "Try a different search or fewer filters."
                : status === "ignored"
                  ? "Issues you ignore are kept here, out of the way."
                  : "Every file that has been checked plays as it should."}
            </EmptyDescription>
          </EmptyHeader>
          {filtered && (
            <EmptyContent>
              <Button variant="outline" onClick={clear}>
                Clear filters
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <SortHead column={table.getColumn("severity")} className="w-9 pr-0">
                  <span className="sr-only">Severity</span>
                </SortHead>
                <SortHead column={table.getColumn("file")}>File</SortHead>
                <SortHead column={table.getColumn("title")} className="hidden w-[30%] md:table-cell">
                  Problem
                </SortHead>
                <TableHead className="hidden w-28 xl:table-cell">Root folder</TableHead>
                <SortHead column={table.getColumn("size")} className="hidden w-20 text-right lg:table-cell">
                  Size
                </SortHead>
                <TableHead className="w-24 sm:w-28">Fix</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map(({ original: row }) => (
                <TableRow key={row.id} onClick={() => change("issue", String(row.id))} data-state={open === row.id ? "selected" : undefined} className="cursor-pointer">
                  <TableCell className="pr-0 align-top md:align-middle">
                    <SeverityIcon severity={row.severity} />
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <button
                      type="button"
                      className="block w-full rounded-sm text-left font-medium break-words focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                      onClick={(event) => {
                        event.stopPropagation()
                        change("issue", String(row.id))
                      }}
                    >
                      {row.name}
                    </button>
                    <span className="block text-muted-foreground md:hidden">{row.title}</span>
                    <span className="hidden truncate text-muted-foreground md:block">{[row.folder, ...row.path.split("/").slice(0, -1)].join(" / ")}</span>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal md:table-cell">{row.title}</TableCell>
                  <TableCell className="hidden truncate xl:table-cell">{row.folder}</TableCell>
                  <TableCell className="hidden text-right tabular-nums lg:table-cell">{bytes(row.size)}</TableCell>
                  <TableCell className="align-top md:align-middle">
                    <FixBadge row={row} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {issues && matching > 0 && (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span>
            {filtered ? `${matching.toLocaleString()} of ${count(rows.length, "issue")}` : count(rows.length, "issue")}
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

      <IssueSheet id={open} onClose={() => change("issue", undefined)} />
    </div>
  )
}
