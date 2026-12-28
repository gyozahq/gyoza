import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router"

import { needClass, needWords, useNeeds as useAttentionNeeds } from "@/app/attention"
import { agentState, projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { PLANNED } from "@/app/project-work"
import { STATUS, useTicketList } from "@/app/tickets/ticket"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { chatTitle, gyoza, timeLeft, type Agent, type Ticket, type Tool } from "@/lib/gyoza"

export type Need =
  | { kind: "wait"; key: string; to: string; title: string }
  | { kind: "thread"; key: string; to: string; title: string; need: "waiting" | "failed" }
  | { kind: "ticket"; key: string; to: string; ticket: Ticket }
  | { kind: "agent"; key: string; to: string; agent: Agent }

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
  const review = (tickets.data ?? []).filter((t) => t.status === "review" && !t.from && (!led.has(t.project) || t.note?.startsWith("Your check:"))).sort((a, b) => b.updated - a.updated)
  const idle = (agents.data ?? []).filter((a) => !a.doing)
  const limited = idle.filter((a) => a.limit * 1000 > Date.now())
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
  const limits = (["claude", "codex"] as const).flatMap((tool) => {
    const held = limited.filter((a) => (a.plan === "codex" ? "codex" : "claude") === tool)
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

/** One row of the needs list: what it is, in the colour it already uses. */
export function NeedRow({ need }: { need: Need }) {
  if (need.kind === "ticket") {
    const [, Icon, color] = STATUS[need.ticket.status] ?? STATUS.todo
    const why = need.ticket.note?.startsWith("Your check:") ? need.ticket.note.replace("Your check: ", "") : "Finished, waiting for you to merge it or send it back"
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-1 font-normal">{need.ticket.title}</ItemTitle>
          <ItemDescription className="line-clamp-1">{why}</ItemDescription>
        </ItemContent>
        <ItemActions className="shrink-0 text-xs text-muted-foreground">{need.ticket.project.split("/").pop()} · Answer</ItemActions>
      </Item>
    )
  }
  if (need.kind === "agent") {
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><AgentMark name={need.agent.name} busy={!!need.agent.doing} off={!need.agent.doing} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{need.agent.project ? `Work in ${need.agent.project.split("/").pop()}` : need.agent.name}</ItemTitle></ItemContent>
        <ItemActions className="max-w-72 text-xs text-muted-foreground"><span className="truncate">{agentState(need.agent).text}</span></ItemActions>
      </Item>
    )
  }
  if (need.kind === "thread") {
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><span className={`size-2 rounded-full ${need.need === "failed" ? "bg-destructive" : "bg-wait"}`} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{need.title}</ItemTitle></ItemContent>
        <ItemActions className={`shrink-0 text-xs ${needClass(need.need)}`}>{needWords(need.need)}</ItemActions>
      </Item>
    )
  }
  return (
    <Item size="sm" className="rounded-none" render={<Link to={need.to} />}>
      <ItemMedia variant="icon"><span className="size-2 rounded-full bg-wait" /></ItemMedia>
      <ItemContent><ItemTitle className="font-normal">{need.title}</ItemTitle></ItemContent>
    </Item>
  )
}
