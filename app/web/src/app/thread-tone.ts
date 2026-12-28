import type { Step } from "@/lib/gyoza"
import { describe, type Kind } from "@/lib/steps"

const TONE: Partial<Record<Kind, string>> = { edit: "bg-yuzu", run: "bg-foreground/60" }

export const failed = (step: Step) => step.t === "tool" && !!step.error
export const tone = (step: Step) => (failed(step) ? "bg-destructive" : TONE[describe(step).kind] ?? "bg-foreground/25")
