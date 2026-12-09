import { useQuery } from "@tanstack/react-query"
import type { Mode } from "@server/api/types.ts"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { profilesQuery } from "@/lib/queries"

export const modes: { id: Mode; name: string; summary: string }[] = [
  { id: "ask", name: "Ask before fixing", summary: "Doctarr lists what it finds. A file only changes when you click Fix, and the original is kept so you can undo it." },
  { id: "report", name: "Report only", summary: "Doctarr never changes a file here. You see what is wrong and decide what to do." },
]

export const kinds = [
  { value: "movies", label: "Movies" },
  { value: "tv", label: "TV" },
]

type Option = { id: string; name: string; summary: string }

function Cards({ name, options, value, onChange }: { name: string; options: Option[]; value: string; onChange: (value: string) => void }) {
  return (
    <RadioGroup value={value} onValueChange={(next) => onChange(String(next))}>
      {options.map((option) => (
        <FieldLabel key={option.id} htmlFor={`${name}-${option.id}`}>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>{option.name}</FieldTitle>
              <FieldDescription>{option.summary}</FieldDescription>
            </FieldContent>
            <RadioGroupItem value={option.id} id={`${name}-${option.id}`} />
          </Field>
        </FieldLabel>
      ))}
    </RadioGroup>
  )
}

export function ProfilePicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { data = [] } = useQuery(profilesQuery)
  return <Cards name="profile" options={data} value={value} onChange={onChange} />
}

export function ModePicker({ value, onChange }: { value: Mode; onChange: (value: Mode) => void }) {
  return <Cards name="mode" options={modes} value={value} onChange={(next) => onChange(next as Mode)} />
}
