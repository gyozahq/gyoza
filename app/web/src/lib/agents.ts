import type { Agent } from "./gyoza.ts"

/** A project's agents, the lead first, then the oldest. */
export const projectAgents = (agents: Agent[], folder: string) => agents.filter((a) => a.project === folder).sort((a, b) =>
  Number(!!b.lead) - Number(!!a.lead) || (a.created ?? 0) - (b.created ?? 0) || a.name.localeCompare(b.name))

/** The agents the person made: those on their own, and those in a project. A lead Gyoza made by itself is left out. */
export function madeAgents(agents: Agent[]) {
  const made = agents.filter((a) => !a.auto)
  return { own: made.filter((a) => !a.project), inProjects: made.filter((a) => a.project) }
}

export const turnsRun = (closed: boolean) =>
  closed ? "Turns also run while Gyoza is closed." : "Turns run only while Gyoza or gyoza host is running."

export const every = (minutes: number) =>
  minutes === 60 ? "Every hour" : minutes === 1440 ? "Every day" : minutes % 1440 === 0 ? `Every ${minutes / 1440} days`
    : minutes % 60 === 0 ? `Every ${minutes / 60} hours` : `Every ${minutes} minutes`

/** When an agent runs, in words: its interval, unless triggers are the only thing that starts it. */
export function runsWhen(a: Pick<Agent, "every" | "gallery" | "triggers">) {
  const t = a.triggers ?? {}
  const events = [
    t.daily?.on && `Daily at ${t.daily.at ?? "09:00"}`,
    t.ci?.on && "When CI fails",
    t.webhook?.on && "On a webhook",
  ].filter((x): x is string => !!x)
  return (a.gallery && events.length ? events : [every(a.every), ...events]).join(" · ")
}
