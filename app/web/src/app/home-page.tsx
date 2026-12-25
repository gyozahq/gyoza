import { useQuery } from "@tanstack/react-query"
import { ChevronDownIcon, FolderIcon, FolderPlusIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { AddProject } from "@/app/add-project"
import { useAskHere } from "@/app/ask"
import { useAsk } from "@/app/ask-store"
import { needClass, needWords, useNeeds } from "@/app/attention"
import { Composer } from "@/app/composer"
import { agentState, projectPath, recent, threadPath, useAgents, useProjects, useNewThread, usePlans } from "@/app/data"
import { AgentMark, Mark } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { PlanRow } from "@/app/settings/plan-row"
import { STATUS, useTicketList } from "@/app/tickets/ticket"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { chatTitle, gyoza, type Agent, type Ticket } from "@/lib/gyoza"

function TicketLine({ ticket }: { ticket: Ticket }) {
  const [label, Icon, color] = STATUS[ticket.status] ?? STATUS.todo
  return (
    <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={`${projectPath(ticket.project)}?ticket=${ticket.id}`} />}>
      <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-1 font-normal">{ticket.title}</ItemTitle>
        {ticket.note && <ItemDescription className="line-clamp-1">{ticket.note}</ItemDescription>}
      </ItemContent>
      <ItemActions className="shrink-0 text-xs text-muted-foreground">{ticket.project.split("/").pop()} · {label}</ItemActions>
    </Item>
  )
}

function AgentLine({ agent }: { agent: Agent }) {
  return (
    <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={`/agent/${encodeURIComponent(agent.name)}`} />}>
      <ItemMedia variant="icon"><AgentMark name={agent.name} busy={!!agent.doing} off={!agent.doing} /></ItemMedia>
      <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{agent.name}</ItemTitle></ItemContent>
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

const GYOZA = "gyoza" // the box talks to the app itself, not to a project's agent

export function HomePage() {
  const projects = useProjects()
  const agents = useAgents()
  const tickets = useTicketList("")
  const waiting = useQuery({ queryKey: ["waiting"], queryFn: gyoza.waiting, retry: false })
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team, retry: false })
  const start = useNewThread()
  const plans = usePlans()
  const [picked, setPicked] = useState(() => localStorage.getItem("lastProject") ?? "")
  const [all, setAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const project = projects.data?.find((p) => p.path === picked) ?? projects.data?.[0]
  const self = picked === GYOZA
  const askGyoza = useAskHere(), { open: answering } = useAsk()
  const pick = (path: string) => { localStorage.setItem("lastProject", path); setPicked(path) }

  const unread = team.data?.find((m) => m.name === "you")?.unread ?? 0
  const approvals = (waiting.data ?? []).filter((w) => w.kind !== "untested")
  // A project's lead reviews its tickets, so only what it leaves to a person is shown here.
  const led = new Set((agents.data ?? []).filter((a) => a.project && !a.paused && !a.closed).map((a) => a.project))
  const review = (tickets.data ?? []).filter((t) => t.status === "review" && !t.from && (!led.has(t.project) || t.note?.startsWith("Your check:"))).sort((a, b) => b.updated - a.updated)
  const stopped = (agents.data ?? []).filter((a) => !a.doing && (a.error || a.limit * 1000 > Date.now()))
  const needs = useNeeds()
  const asking = recent(projects.data).filter((c) => needs[c.id] === "waiting" || needs[c.id] === "failed")
  const lines = [
    ...asking.map((c) => (
      <Item key={c.id} size="sm" className="flex-nowrap rounded-none" render={<Link to={threadPath(c)} />}>
        <ItemMedia variant="icon"><span className={`size-2 rounded-full ${needs[c.id] === "failed" ? "bg-destructive" : "bg-wait"}`} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(c.title)}</ItemTitle></ItemContent>
        <ItemActions className={`shrink-0 text-xs ${needClass(needs[c.id])}`}>{needWords(needs[c.id])}</ItemActions>
      </Item>
    )),
    ...approvals.map((w, n) => <Waiting key={`yes${n}`} to="/learning" text={w.kind === "test" ? "A test waits for your yes" : "Changes are ready to go live"} />),
    ...(unread > 0 ? [<Waiting key="unread" to="/agents" text={`${unread} unread from your agents`} />] : []),
    ...review.map((t) => <TicketLine key={t.id} ticket={t} />),
    ...(stopped.length === 1 ? [<AgentLine key="stopped" agent={stopped[0]} />] : []),
    ...(stopped.length > 1 ? [<Waiting key="stopped" to="/agents" text={`${stopped.length} agents stopped: ${stopped.map((a) => a.name).join(", ")}`} />] : []),
  ]

  if (plans.data && !plans.data.some((p) => p.signed_in || p.models.some((m) => m.id.includes("/")))) return (
    <div className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[24vh] flex w-full max-w-2xl flex-col gap-6 pb-12">
        <div className="flex flex-col gap-2 text-center">
          <h1 className="text-4xl font-semibold tracking-tight">Connect a plan to start</h1>
          <p className="text-sm text-muted-foreground">Use a plan you already pay for. You sign in on that company's page, and Gyoza never sees your login.</p>
        </div>
        <Rows>{plans.data.map((p) => <PlanRow key={p.tool} plan={p} />)}</Rows>
      </div>
    </div>
  )
  if (answering) return <div className="h-8" data-tauri-drag-region /> // one message box at a time
  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[24vh] flex w-full max-w-2xl flex-col gap-8 pb-12">
        <div className="flex flex-col gap-5">
          <h1 className="text-center text-4xl font-semibold tracking-tight">What should we work on?</h1>
          <Composer plain={self} placeholder={self ? "Ask about anything, or say what to do" : "Ask, or describe what you want done"} folder={self ? "" : project?.path ?? ""} onSend={(m) => (self ? askGyoza(m.text) : project ? start(project.path, m) : setAdding(true))}>
            <DropdownMenu>
              <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
                {self ? <><Mark className="w-4.5" /> Gyoza</> : <><FolderIcon /> {project?.name ?? "Project"}</>} <ChevronDownIcon className="opacity-50" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuRadioGroup value={self ? GYOZA : project?.path} onValueChange={pick}>
                  <DropdownMenuRadioItem closeOnClick value={GYOZA}><Mark className="w-4" /> Gyoza, about everything</DropdownMenuRadioItem>
                  {projects.data?.map((p) => <DropdownMenuRadioItem closeOnClick key={p.path} value={p.path}><FolderIcon /> {p.name}</DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setAdding(true)}><FolderPlusIcon /> Add a folder</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </Composer>
          {projects.data?.length === 0 && <p className="text-sm text-muted-foreground">Add a folder to start your first thread.</p>}
          {projects.isError && <p className="text-sm text-destructive">Gyoza could not read your projects.</p>}
          <AddProject open={adding} onOpenChange={setAdding} onAdded={pick} />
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
