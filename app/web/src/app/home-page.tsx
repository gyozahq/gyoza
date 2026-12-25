import { useQuery } from "@tanstack/react-query"
import { ChevronDownIcon, FolderIcon, FolderPlusIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { AddProject } from "@/app/add-project"
import { needClass, needWords, useNeeds } from "@/app/attention"
import { Composer } from "@/app/composer"
import { agentState, projectPath, recent, useAgents, useProjects, useNewThread } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { inOrder, ThreadList } from "@/app/thread-list"
import { STATUS, useTicketList } from "@/app/tickets/ticket"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { chatTitle, gyoza, isLive, type Agent, type Ticket } from "@/lib/gyoza"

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

export function HomePage() {
  const projects = useProjects()
  const agents = useAgents()
  const tickets = useTicketList("")
  const waiting = useQuery({ queryKey: ["waiting"], queryFn: gyoza.waiting, retry: false })
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team, retry: false })
  const start = useNewThread()
  const [picked, setPicked] = useState(() => localStorage.getItem("lastProject") ?? "")
  const [all, setAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const project = projects.data?.find((p) => p.path === picked) ?? projects.data?.[0]
  const pick = (path: string) => { localStorage.setItem("lastProject", path); setPicked(path) }

  const unread = team.data?.find((m) => m.name === "you")?.unread ?? 0
  const approvals = (waiting.data ?? []).filter((w) => w.kind !== "untested")
  const review = (tickets.data ?? []).filter((t) => t.status === "review").sort((a, b) => b.updated - a.updated)
  const stopped = (agents.data ?? []).filter((a) => !a.doing && (a.error || a.limit * 1000 > Date.now()))
  const working = (agents.data ?? []).filter((a) => a.doing)
  const doing = (tickets.data ?? []).filter((t) => t.status === "doing")
  const chats = inOrder(recent(projects.data))
  const ticketCopies = new Set(doing.map((t) => t.copy)) // a running ticket is listed once, as the ticket
  const live = chats.filter((c) => isLive(c) && !ticketCopies.has(c.cwd))
  const latest = chats.filter((c) => !isLive(c)).slice(0, 5)
  const names = new Map((projects.data ?? []).flatMap((p) => p.chats.map((c) => [c.id, p.name] as const)))
  const needs = useNeeds()
  const marked = chats.filter((c) => needs[c.id])

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[14vh] flex w-full max-w-2xl flex-col gap-8 pb-12">
        <div className="flex flex-col gap-5">
          <h1 className="text-center text-3xl font-semibold tracking-tight">What should we work on?</h1>
          <Composer placeholder="Ask, or describe what you want done" folder={project?.path ?? ""} onSend={(m) => (project ? start(project.path, m) : setAdding(true))}>
            <DropdownMenu>
              <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
                <FolderIcon /> {project?.name ?? "Project"} <ChevronDownIcon className="opacity-50" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuRadioGroup value={project?.path} onValueChange={pick}>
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

        {(review.length > 0 || stopped.length > 0 || approvals.length > 0 || unread > 0 || marked.length > 0) && (
          <Section title="Needs you" action={review.length > 3 && (
            <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setAll(!all)}>{all ? "Show fewer" : `${review.length - 3} more to review`}</Button>
          )}>
            <Rows>
              {unread > 0 && <Waiting to="/agents" text={`${unread} unread from your agents`} />}
              {approvals.map((w, n) => <Waiting key={n} to="/knowledge" text={w.kind === "test" ? "A test waits for your yes" : "Changes are ready to go live"} />)}
              {marked.map((c) => (
                <Item key={c.id} size="sm" className="flex-nowrap rounded-none" render={<Link to={`/thread/${encodeURIComponent(c.id)}`} />}>
                  <ItemMedia variant="icon"><span className={`size-2 rounded-full ${needs[c.id] === "failed" ? "bg-destructive" : needs[c.id] === "waiting" ? "bg-wait" : "bg-good"}`} /></ItemMedia>
                  <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(c.title)}</ItemTitle></ItemContent>
                  <ItemActions className={`shrink-0 text-xs ${needClass(needs[c.id])}`}>{needWords(needs[c.id])}</ItemActions>
                </Item>
              ))}
              {(all ? review : review.slice(0, 3)).map((t) => <TicketLine key={t.id} ticket={t} />)}
              {stopped.length === 1 && <AgentLine agent={stopped[0]} />}
              {stopped.length > 1 && <Waiting to="/agents" text={`${stopped.length} agents stopped: ${stopped.map((a) => a.name).join(", ")}`} />}
            </Rows>
          </Section>
        )}
        {(working.length > 0 || doing.length > 0 || live.length > 0) && (
          <Section title="Running">
            {(working.length > 0 || doing.length > 0) && (
              <Rows>
                {doing.map((t) => <TicketLine key={t.id} ticket={t} />)}
                {working.map((a) => <AgentLine key={a.name} agent={a} />)}
              </Rows>
            )}
            {live.length > 0 && <ThreadList chats={live} projects={names} />}
          </Section>
        )}
        {projects.isPending ? <Skeleton className="h-40" /> : latest.length > 0 && (
          <Section title="Recent threads" action={<Link to="/threads" className="text-xs text-muted-foreground hover:text-foreground">All threads</Link>}>
            <ThreadList chats={latest} projects={names} />
          </Section>
        )}
      </div>
    </div>
  )
}
