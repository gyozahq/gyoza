import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { past } from "@/app/settings/past"
import { Row } from "@/app/settings/parts"
import { TOOLS } from "@/app/settings/tools"
import { timeLeft, type PlanLimit } from "@/lib/gyoza"
import { useNow } from "@/lib/now"
import { cn } from "@/lib/utils"

/** Each plan's window: how much is used and how long until it resets. */
export function PlanLimits({ limits, seen = true }: { limits: PlanLimit[]; seen?: boolean }) {
  const now = useNow() / 1000
  return (
    <Rows>
      {limits.map((l, i) => {
        const over = !!l.resets && l.resets <= now
        const reset = !l.resets ? "" : over ? "Resets now" : `Resets in ${timeLeft(l.resets, now)}`
        return (
          <Row key={i}
            title={<><ToolLogo tool={l.tool} /> {TOOLS[l.tool]}{l.minutes === 300 ? ", 5 hours" : l.minutes === 10080 ? ", 1 week" : ", plan window"}</>}
            about={[reset, seen ? `seen ${past(l.seen)}` : ""].filter(Boolean).join(" · ")}>
            <span className={cn("shrink-0 text-sm tabular-nums", !over && (l.used ?? 100) >= 90 && "text-wait")}>
              {over ? "Has reset since" : l.used == null ? "Limit reached" : `${Math.round(l.used)}% used`}
            </span>
          </Row>
        )
      })}
    </Rows>
  )
}
