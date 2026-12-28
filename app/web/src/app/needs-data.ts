import { useQuery } from "@tanstack/react-query"

import { useNeeds as useAttentionNeeds } from "@/app/attention"
import { agentTool } from "@/app/agents/words"
import { projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { PLANNED } from "@/app/project-work"
import { useTicketList } from "@/app/tickets/ticket"
import { chatTitle, gyoza, timeLeft, type Agent, type Ticket, type Tool } from "@/lib/gyoza"
import { useNow } from "@/lib/now"
import { byRisk } from "@/lib/risk"

export type Need =
  | { kind: "wait"; key: string; to: string; title: string }
  | { kind: "thread"; key: string; to: string; title: string; need: "waiting" | "failed" }
  | { kind: "ticket"; key: string; to: string; ticket: Ticket }
  | { kind: "agent"; key: string; to: string; agent: Agent }

const BUDGET_REACHED = "Your check: Budget reached:" // as the engine's budget.REACHED
const PLAN_NAME: Record<Tool, string> = { claude: "Claude", codex: "Codex", grok: "Grok" }

/** Everything the person must act on: threads that ask, tickets in review, agents that wait or failed. */
export function useNeeds(): Need[] {
  const projects = useProjects()
  const agents = useAgents()
  const tickets = useTicketList("")
  const waiting = useQuery({ queryKey: ["waiting"], queryFn: gyoza.waiting, retry: false })
  const prompts = useQuery({ queryKey: ["prompts"], queryFn: gyoza.pendingPrompts, retry: false, refetchInterval: 4_000 })
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team, retry: false })
  const needs = useAttentionNeeds()
  const unread = team.data?.find((m) => m.name === "you")?.unread ?? 0
  const approvals = (waiting.data ?? []).filter((w) => w.kind !== "untested")
  // A project's lead reviews its tickets, so only what it leaves to a person is shown here.
  const led = new Set((agents.data ?? []).filter((a) => a.project && !a.paused && !a.closed).map((a) => a.project))
  const capped = (t: Ticket) => !t.from && t.status === "todo" && !!t.note?.startsWith(BUDGET_REACHED)
  const held = (t: Ticket) => !!t.note?.startsWith("Your check:")
  const ready = (t: Ticket) => t.status === "review" && (!t.from || !!t.copy || held(t))
  const review = (tickets.data ?? []).filter((t) => capped(t) || (ready(t) && (!led.has(t.project) || held(t)))).sort((a, b) => byRisk(a.risk, b.risk) || b.updated - a.updated)
  const now = useNow()
  const idle = (agents.data ?? []).filter((a) => !a.doing)
  const limited = idle.filter((a) => a.limit * 1000 > now)
  const failing = idle.filter((a) => a.error && !limited.includes(a))
  const asking = recent(projects.data).filter((c) => needs[c.id] === "waiting" || needs[c.id] === "failed")
  const known = new Set(asking.filter((c) => needs[c.id] === "waiting").map((c) => c.id))
  const copies = new Map((tickets.data ?? []).map((t) => [t.copy, t]))
  const names: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok Build" }
  const ask = (prompt: NonNullable<typeof prompts.data>[number]) => {
    const who = names[prompt.tool ?? ""] ?? "A thread"
    if (prompt.t === "question") return `${who} asks: ${prompt.questions[0]?.text ?? "a question"}`
    return `${who} needs permission: ${prompt.name}`
  }
  const asked = (prompts.data ?? []).flatMap((prompt): Need[] => {
    if (prompt.chat && known.has(prompt.chat)) return []
    const ticket = copies.get(prompt.folder)
    const to = prompt.chat ? threadPath({ id: prompt.chat }) : ticket ? `${projectPath(ticket.project)}?ticket=${ticket.id}` : "/needs"
    return [{ kind: "wait", key: `prompt:${prompt.token}`, to, title: ask(prompt) }]
  })
  const planned = new Map<string, number>()
  for (const t of tickets.data ?? []) if (t.status === "todo" && !t.from && t.note?.startsWith(PLANNED)) planned.set(t.project, (planned.get(t.project) ?? 0) + 1)
  const limits = (["claude", "codex", "grok"] as const).flatMap((tool) => {
    const held = limited.filter((a) => agentTool(a) === tool)
    return held.length ? [{ tool, count: held.length, resets: Math.max(...held.map((a) => a.limit)) }] : []
  })
  const wait = (title: string, key: string, to: string): Need => ({ kind: "wait", key, to, title })
  const rows: Need[] = [
    ...limits.map((l) => {
      const left = timeLeft(l.resets)
      return wait(
        `${PLAN_NAME[l.tool]} is at its limit.${left ? ` Resets in ${left}.` : ""} ${l.count === 1 ? "One agent waits" : `${l.count} agents wait`}.`,
        `limit:${l.tool}`, "/settings")
    }),
    ...asking.map((c): Need => ({ kind: "thread", key: c.id, to: threadPath(c), title: chatTitle(c.title), need: needs[c.id] as "waiting" | "failed" })),
    ...asked,
    ...[...planned].map(([path, n]) => wait(
      `${path.split("/").pop()}: a plan of ${n} ${n === 1 ? "part" : "parts"} waits for your go`,
      `plan:${path}`, `${projectPath(path)}?tab=todo`)),
    ...approvals.map((w, n) => wait(w.kind === "test" ? "A test waits for your yes" : "Changes are ready to go live", `yes${n}`, "/learning")),
    ...(unread > 0 ? [wait(`${unread} unread from your agents`, "unread", "/agents")] : []),
    ...review.map((t): Need => ({ kind: "ticket", key: t.id, to: `${projectPath(t.project)}?ticket=${t.id}`, ticket: t })),
    ...failing.map((a): Need => ({ kind: "agent", key: a.name, to: `/agent/${encodeURIComponent(a.name)}`, agent: a })),
  ]
  return rows
}
