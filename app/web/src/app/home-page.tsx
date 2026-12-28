import { useQuery } from "@tanstack/react-query"
import { FolderPlusIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { AddProject } from "@/app/add-project"
import { needClass, needWords, useNeeds } from "@/app/attention"
import { Composer, type Message } from "@/app/composer"
import { ProjectPicker, AUTO } from "@/app/project-picker"
import { agentState, isLoose, projectPath, recent, threadPath, useAgents, useNewThread, useProjects, usePlans } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { PlanRow } from "@/app/settings/plan-row"
import { PLANNED } from "@/app/project-work"
import { STATUS, useTicketList } from "@/app/tickets/ticket"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { chatTitle, clock, gyoza, type Agent, type Ticket, type Tool } from "@/lib/gyoza"

function TicketLine({ ticket }: { ticket: Ticket }) {
  const [, Icon, color] = STATUS[ticket.status] ?? STATUS.todo
  const why = ticket.note?.startsWith("Your check:") ? ticket.note.replace("Your check: ", "") : "Finished, waiting for you to merge it or send it back"
  return (
    <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={`${projectPath(ticket.project)}?ticket=${ticket.id}`} />}>
      <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-1 font-normal">{ticket.title}</ItemTitle>
        <ItemDescription className="line-clamp-1">{why}</ItemDescription>
      </ItemContent>
      <ItemActions className="shrink-0 text-xs text-muted-foreground">{ticket.project.split("/").pop()} · Answer</ItemActions>
    </Item>
  )
}

function AgentLine({ agent }: { agent: Agent }) {
  return (
    <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={`/agent/${encodeURIComponent(agent.name)}`} />}>
      <ItemMedia variant="icon"><AgentMark name={agent.name} busy={!!agent.doing} off={!agent.doing} /></ItemMedia>
      <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{agent.project ? `Work in ${agent.project.split("/").pop()}` : agent.name}</ItemTitle></ItemContent>
      <ItemActions className="max-w-72 text-xs text-muted-foreground"><span className="truncate">{agentState(agent).text}</span></ItemActions>
    </Item>
  )
}

function Waiting({ to, text }: { to: string; text: string }) {
  return (
    <Item size="sm" className="rounded-none" render={<Link to={to} />}>
      <ItemMedia variant="icon"><span className="size-2 rounded-full bg-wait" /></ItemMedia>
      <ItemContent><ItemTitle className="font-normal">{text}</ItemTitle></ItemContent>
    </Item>
  )
}

const PLAN_NAME: Record<Tool, string> = { claude: "Claude", codex: "Codex", grok: "Grok" }

export function HomePage() {
  const projects = useProjects()
  const agents = useAgents()
  const tickets = useTicketList("")
  const waiting = useQuery({ queryKey: ["waiting"], queryFn: gyoza.waiting, retry: false })
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team, retry: false })
  const plans = usePlans()
  const [all, setAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const start = useNewThread()
  const [project, setProject] = useState(AUTO)
  const [picking, setPicking] = useState("")
  const begin = async (m: Message) => {
    if (project !== AUTO) return start(project, m)
    setPicking(m.text)
    const path = await gyoza.pickProject(m.text).catch(() => "")
    start(path, m)
  }

  const unread = team.data?.find((m) => m.name === "you")?.unread ?? 0
  const approvals = (waiting.data ?? []).filter((w) => w.kind !== "untested")
  // A project's lead reviews its tickets, so only what it leaves to a person is shown here.
  const led = new Set((agents.data ?? []).filter((a) => a.project && !a.paused && !a.closed).map((a) => a.project))
  const review = (tickets.data ?? []).filter((t) => t.status === "review" && !t.from && (!led.has(t.project) || t.note?.startsWith("Your check:"))).sort((a, b) => b.updated - a.updated)
  const idle = (agents.data ?? []).filter((a) => !a.doing)
  const limited = idle.filter((a) => a.limit * 1000 > Date.now())
  const failing = idle.filter((a) => a.error && !limited.includes(a))
  const needs = useNeeds()
  const asking = recent(projects.data).filter((c) => needs[c.id] === "waiting" || needs[c.id] === "failed")
  const planned = new Map<string, number>()
  for (const t of tickets.data ?? []) if (t.status === "todo" && !t.from && t.note?.startsWith(PLANNED)) planned.set(t.project, (planned.get(t.project) ?? 0) + 1)
  // Everything one plan's limit stopped is a single line, with when it lifts.
  const limits = (["claude", "codex"] as const).flatMap((tool) => {
    const held = limited.filter((a) => (a.plan === "codex" ? "codex" : "claude") === tool)
    return held.length ? [{ tool, count: held.length, resets: Math.max(...held.map((a) => a.limit)) }] : []
  })
  const lines = [
    ...limits.map((l) => <Waiting key={`limit:${l.tool}`} to="/settings" text={`${PLAN_NAME[l.tool]} is at its limit until ${clock(l.resets)}. ${l.count === 1 ? "One agent waits" : `${l.count} agents wait`}.`} />),
    ...asking.map((c) => (
      <Item key={c.id} size="sm" className="flex-nowrap rounded-none" render={<Link to={threadPath(c)} />}>
        <ItemMedia variant="icon"><span className={`size-2 rounded-full ${needs[c.id] === "failed" ? "bg-destructive" : "bg-wait"}`} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(c.title)}</ItemTitle></ItemContent>
        <ItemActions className={`shrink-0 text-xs ${needClass(needs[c.id])}`}>{needWords(needs[c.id])}</ItemActions>
      </Item>
    )),
    ...[...planned].map(([path, n]) => <Waiting key={`plan:${path}`} to={`${projectPath(path)}?tab=todo`} text={`${path.split("/").pop()}: a plan of ${n} ${n === 1 ? "part" : "parts"} waits for your go`} />),
    ...approvals.map((w, n) => <Waiting key={`yes${n}`} to="/learning" text={w.kind === "test" ? "A test waits for your yes" : "Changes are ready to go live"} />),
    ...(unread > 0 ? [<Waiting key="unread" to="/agents" text={`${unread} unread from your agents`} />] : []),
    ...review.map((t) => <TicketLine key={t.id} ticket={t} />),
    ...failing.map((a) => <AgentLine key={a.name} agent={a} />),
  ]

  // Reading the plans takes a moment, and which screen comes next depends on them.
  if (plans.isPending) return (
    <div data-page="" className="flex h-full items-center justify-center px-6">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Looking for your plans</p>
    </div>
  )
  if (plans.data && !plans.data.some((p) => p.signed_in || p.models.some((m) => m.id.includes("/")))) return (
    <div data-page="" className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[24vh] flex w-full max-w-2xl flex-col gap-6 pb-12 max-md:mt-6">
        <div className="flex flex-col gap-2 text-center">
          <h1 className="text-4xl font-semibold tracking-tight">Connect a plan to start</h1>
          <p className="text-sm text-muted-foreground">Use a plan you already pay for. You sign in on that company's page, and Gyoza never sees your login.</p>
        </div>
        <Rows>{plans.data.map((p) => <PlanRow key={p.tool} plan={p} />)}</Rows>
      </div>
    </div>
  )
  return (
    <div data-page="" className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[24vh] flex w-full max-w-2xl flex-col gap-8 pb-12 max-md:mt-6">
        <div className="flex flex-col gap-5">
          <h1 className="text-center text-4xl font-semibold tracking-tight">What should we work on?</h1>
          {picking ? (
            <div className="flex flex-col gap-4">
              <p className="max-w-[85%] self-end rounded-2xl bg-muted px-3.5 py-2 text-sm whitespace-pre-wrap">{picking}</p>
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Finding the right project</p>
            </div>
          ) : (
            <Composer placeholder="Ask anything, or say what to do" folder={project === AUTO ? "" : project} onSend={(m) => void begin(m)}>
              <ProjectPicker value={project} onPick={setProject} onAdd={() => setAdding(true)} />
            </Composer>
          )}
          {projects.data?.every((p) => isLoose(p.path)) && (
            <Button variant="outline" size="sm" className="self-center" onClick={() => setAdding(true)}><FolderPlusIcon /> Add a folder to start</Button>
          )}
          {projects.isError && <p className="text-sm text-destructive">Gyoza could not read your projects.</p>}
          <AddProject open={adding} onOpenChange={setAdding} />
        </div>

        {lines.length > 0 && (
          <Section title="Needs you" action={lines.length > 3 && (
            <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setAll(!all)}>{all ? "Show fewer" : `${lines.length - 3} more`}</Button>
          )}>
            <Rows>{all ? lines : lines.slice(0, 3)}</Rows>
          </Section>
        )}
      </div>
    </div>
  )
}
