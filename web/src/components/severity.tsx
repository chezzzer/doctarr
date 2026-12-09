import type { Severity } from "@server/api/types.ts"
import { InfoIcon, WarningIcon, XCircleIcon } from "@phosphor-icons/react"
import { cn } from "@/lib/utils"

export const severityNames: Record<Severity, string> = { error: "Won't play untouched", warning: "Worth fixing", info: "For your information" }

const icons = { error: XCircleIcon, warning: WarningIcon, info: InfoIcon }
const tones = { error: "text-destructive", warning: "text-warning", info: "text-muted-foreground" }

export function SeverityIcon({ severity, className }: { severity: Severity; className?: string }) {
  const Icon = icons[severity]
  return <Icon weight="fill" className={cn("size-4 shrink-0", tones[severity], className)} aria-label={severityNames[severity]} />
}
