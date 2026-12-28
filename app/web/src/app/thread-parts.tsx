import { useUsed } from "@/app/thread-list"
import type { Step } from "@/lib/gyoza"
import { describe, type Kind } from "@/lib/steps"
import { money, tokenCount } from "@/lib/tokens"
import { cn } from "@/lib/utils"

const TONE: Partial<Record<Kind, string>> = { edit: "bg-yuzu", run: "bg-foreground/60" }

export const failed = (step: Step) => step.t === "tool" && !!step.error
export const tone = (step: Step) => (failed(step) ? "bg-destructive" : TONE[describe(step).kind] ?? "bg-foreground/25")

export const Count = ({ added, removed }: { added: number; removed: number }) => (
  <span className="tabular-nums"><span className="text-good">+{added}</span> <span className="text-destructive">−{removed}</span></span>
)

/** The whole thread's tokens and cost, below the conversation. */
export function ThreadTotal({ chat }: { chat: string }) {
  const used = useUsed().data?.chats[chat]
  if (!used) return null
  return (
    <p className="text-center text-xs text-muted-foreground tabular-nums">
      This thread: {tokenCount(used.total)} tokens · {money(used.cost)} at API prices
    </p>
  )
}

/** One thin mark for every step: tall for an edit, shorter for a command, shortest for reading. */
export function Marks({ steps, className }: { steps: Step[]; className?: string }) {
  const shown = steps.slice(-40)
  return (
    <span aria-hidden className={cn("flex h-4 shrink-0 items-end gap-[3px]", className)}>
      {shown.map((s, n) => {
        const { kind } = describe(s)
        return <i key={n} className={cn("w-[3px] rounded-full", kind === "edit" ? "h-4" : kind === "run" ? "h-3" : "h-1.5", tone(s))} />
      })}
    </span>
  )
}
