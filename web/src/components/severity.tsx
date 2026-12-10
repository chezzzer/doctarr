import type { Severity } from "@server/api/types.ts"
import { Pip, type Tone } from "@/components/meter"

export const severityNames: Record<Severity, string> = { error: "Won't play as is", warning: "Worth fixing", info: "Note" }

export const severityTones: Record<Severity, Tone> = { error: "bad", warning: "warning", info: "note" }

export function SeverityPip({ severity, className }: { severity: Severity; className?: string }) {
  return <Pip tone={severityTones[severity]} label={severityNames[severity]} className={className} />
}
