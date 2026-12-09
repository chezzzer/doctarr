import type { Kind } from "@server/api/types.ts"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export function KindToggle({ value, onChange }: { value: Kind; onChange: (kind: Kind) => void }) {
  return (
    <ToggleGroup
      variant="outline"
      size="sm"
      spacing={0}
      value={[value]}
      onValueChange={(next) => next[0] && onChange(next[0] as Kind)}
      aria-label="What this folder holds"
    >
      <ToggleGroupItem value="movies">Movies</ToggleGroupItem>
      <ToggleGroupItem value="tv">TV</ToggleGroupItem>
    </ToggleGroup>
  )
}
