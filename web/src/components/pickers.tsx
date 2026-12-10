import { useQuery } from "@tanstack/react-query"
import type { Language, Mode } from "@server/api/types.ts"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger, ComboboxValue } from "@/components/ui/combobox"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { languagesQuery, profilesQuery } from "@/lib/queries"

export const modes: { id: Mode; name: string; summary: string }[] = [
  { id: "ask", name: "Ask before fixing", summary: "A file changes only when you click Fix. The original is kept, so you can undo." },
  { id: "auto", name: "Fix automatically", summary: "Files are fixed as they arrive. The first 3 fixes of each problem wait for your OK." },
  { id: "report", name: "Report only", summary: "Nothing here is ever changed. Issues are listed, and that is all." },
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

// A language is found by the start of its name or of any of its codes, so "fr", "fre" and "fra" all find French and not Afrikaans.
const matches = (language: Language, query: string) => {
  const typed = query.trim().toLowerCase()
  return [language.name.toLowerCase(), language.code, ...language.also].some((known) => known.startsWith(typed))
}

export function LanguagePicker({ id, value, onChange }: { id: string; value: string; onChange: (code: string) => void }) {
  const { data = [] } = useQuery(languagesQuery)
  // A code saved through the API may not be one of the listed languages. It is shown as it is and kept unless another is picked.
  const items = data.some((language) => language.code === value) || !value ? data : [{ code: value, name: value, also: [] }, ...data]
  return (
    <Combobox
      items={items}
      value={items.find((language) => language.code === value) ?? null}
      onValueChange={(language: Language | null) => language && onChange(language.code)}
      itemToStringLabel={(language: Language) => language.name}
      isItemEqualToValue={(a: Language, b: Language) => a.code === b.code}
      filter={matches}
      autoHighlight
    >
      <ComboboxTrigger id={id} render={<Button variant="outline" className="max-w-56 justify-between font-normal" />}>
        <ComboboxValue />
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxInput showTrigger={false} placeholder="Search" aria-label="Search languages" />
        <ComboboxEmpty>No language by that name</ComboboxEmpty>
        <ComboboxList>
          {(language: Language) => (
            <ComboboxItem key={language.code} value={language}>
              {language.name}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
