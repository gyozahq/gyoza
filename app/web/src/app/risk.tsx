import { RISK_WORDS, riskClass, type Risk } from "@/lib/risk"
import { cn } from "@/lib/utils"

/** A change's risk tier and the reasons for it, inline rather than on hover. */
export function RiskLine({ risk, className }: { risk?: Risk; className?: string }) {
  if (!risk) return null
  return (
    <span className={cn("text-xs", className)}>
      <span className={riskClass(risk.tier)}>{RISK_WORDS[risk.tier]}</span>
      {!!risk.why.length && <span className="text-muted-foreground"> · {risk.why.join(", ")}</span>}
    </span>
  )
}
