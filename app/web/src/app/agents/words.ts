import { agentState } from "@/app/data"
import type { Agent } from "@/lib/gyoza"

export const agentTool = (a: Agent) => a.plan === "claude-code" ? "claude" : a.plan
export const toolName = (a: Agent) => ({ claude: "Claude", codex: "Codex", grok: "Grok Build" })[agentTool(a)]

export const every = (minutes: number) =>
  minutes === 60 ? "Every hour" : minutes === 1440 ? "Every day" : minutes % 1440 === 0 ? `Every ${minutes / 1440} days`
    : minutes % 60 === 0 ? `Every ${minutes / 60} hours` : `Every ${minutes} minutes`

/** A time of day, with the date when it is not today. */
export function when(seconds: number) {
  const d = new Date(seconds * 1000)
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`
}

/** A raw error from a turn as a short reason. */
export function reason(error: string, tool: string) {
  if (/limit/i.test(error)) return `${tool} is at its usage limit`
  if (/took too long/i.test(error)) return "it took too long and was stopped"
  if (/no actions/i.test(error)) return "it came back without a decision"
  if (/log(ged)? ?in|auth|401|credential/i.test(error)) return `${tool} is not signed in`
  if (/command not found|no such file.*(claude|codex)/i.test(error)) return `${tool} could not be started on this computer`
  return "something went wrong"
}

/** What the agent is doing, when it goes next, or why it stopped. */
export function status(a: Agent): { text: string; tone: "busy" | "wait" | "quiet" } {
  // The engine names tickets by id while it works them.
  if (a.doing) return { text: a.doing.replace(/^(Reviewing|Starting) \S+-\d+$/, "$1 a ticket"), tone: "busy" }
  const why = a.error && reason(a.error, toolName(a))
  if (a.paused && a.error?.startsWith("Your check: Budget reached")) return { text: `Paused: ${a.error.replace("Your check: ", "")}`, tone: "wait" }
  if (a.paused) return why ? { text: `Paused after a failed turn: ${why}`, tone: "wait" } : { text: "Paused", tone: "quiet" }
  const later = a.next * 1000 > Date.now()
  if (!a.next && a.gallery && Object.values(a.triggers ?? {}).some((t) => t?.on)) {
    return why ? { text: `Stopped: ${why}. Waiting for its next trigger`, tone: "wait" }
      : { text: "Waiting for its next trigger", tone: "quiet" }
  }
  if (why) return { text: `Stopped: ${why}. Tries again ${later ? `at ${when(a.next)}` : "now"}`, tone: "wait" }
  if (!a.next) return { text: "Has not had a turn yet", tone: "quiet" }
  return later ? { text: `Next turn at ${when(a.next)}`, tone: "quiet" } : agentState(a)
}
