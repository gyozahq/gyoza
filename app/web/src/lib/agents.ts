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
