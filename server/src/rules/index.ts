import type { Probe } from "../probe/ffprobe.ts"
import { rules, type Context } from "./audio.ts"

export { rules, type Context, type Severity } from "./audio.ts"

export const ruleById = (id: string) => rules.find((rule) => rule.id === id)

export function evaluate(probe: Probe, ctx: Context) {
  return rules.flatMap((rule) => {
    const finding = rule.detect(probe, ctx)
    return finding ? [{ rule: rule.id, severity: rule.severity, ...finding, proposal: rule.plan?.(probe, ctx) }] : []
  })
}
