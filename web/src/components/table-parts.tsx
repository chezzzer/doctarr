import { CaretDownIcon, CaretUpIcon } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { TableHead } from "@/components/ui/table"

export type Option = { value: string; label: string; count: number }

export function Facet({ title, options, selected, onChange }: { title: string; options: Option[]; selected: string[]; onChange: (next: string[]) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        {title}
        {selected.length > 0 && <span className="text-muted-foreground tabular-nums">{selected.length}</span>}
        <CaretDownIcon data-icon="inline-end" className="text-muted-foreground" />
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

type Sortable = { getIsSorted: () => false | "asc" | "desc"; getToggleSortingHandler: () => undefined | ((event: unknown) => void) }

export function SortHead({ column, children, className }: { column?: Sortable; children: React.ReactNode; className?: string }) {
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
