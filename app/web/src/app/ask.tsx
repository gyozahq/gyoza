import { useQueryClient } from "@tanstack/react-query"
import { PlayIcon, SquareIcon } from "lucide-react"
import { useEffect, useRef } from "react"
import { Link, useNavigate } from "react-router"
import { Streamdown } from "streamdown"

import { ask, called, newAsk, stopAsk, useAsk, type Asked } from "@/app/ask-store"
import { agentState, projectPath, recent, threadPath, useAgents, usePickTool, useProjects } from "@/app/data"
import { AgentMark, Mark, ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { STATUS, useTicketList } from "@/app/tickets/ticket"
import type { Message } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { ago, chatTitle } from "@/lib/gyoza"

const DOING: Record<string, string> = {
  find_tickets: "Looking through tickets", read_ticket: "Reading the ticket", add_ticket: "Adding a ticket", change_ticket: "Changing the ticket", delete_ticket: "Deleting the ticket",
  run_ticket: "Starting work", list_projects: "Looking at your projects", find_threads: "Looking through threads", read_thread: "Reading the thread",
  find_knowledge: "Looking through memory and knowledge", remember: "Remembering", correct: "Noting the correction", list_agents: "Checking your agents",
  message_agent: "Writing to the agent", to_project: "Taking it to the project", pause_agent: "Changing the agent", watch_ci: "Setting the CI watch", open_page: "Opening it", show: "Bringing it up",
}
const PAGES = ["threads", "knowledge", "memory", "learning", "agents", "settings"]

/** Sends a message from Home. Work on a project moves on to that project's chat. */
export function useAskGyoza() {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const agents = useAgents().data, tickets = useTicketList("").data
  const projects = useProjects().data
  const pick = usePickTool()
  const go = (page: string) => {
    const name = page.trim().replace(/^\//, "").toLowerCase()
    const ticket = tickets?.find((t) => t.id.toLowerCase() === name)
    if (name === "home") navigate("/")
    else if (PAGES.includes(name)) navigate(`/${name}`)
    else if (/^(claude|codex|grok):/.test(page)) navigate(threadPath({ id: page }))
    else if (ticket) navigate(`${projectPath(ticket.project)}?ticket=${ticket.id}`)
    else if (agents?.some((a) => a.name === page)) navigate(`/agent/${encodeURIComponent(page)}`)
    else if (page.startsWith("/")) navigate(projectPath(page))
  }
  const hand = (project: string, message: string, files: string[]) => {
    if (!projects?.some((p) => p.path === project)) return // the tool answers that there is no such project
    const say: Message = { text: message, files, tool: pick(), model: "", effort: "", access: "edit", browser: false, own: false, from: "", without: [], off: [] }
    navigate(projectPath(project), { state: { say } })
  }
  return (text: string, files: string[] = []) => void ask(text, { files, queries, go, hand, tool: pick() })
}

const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : [])

/** The things an answer is about, live and usable. */
function Shown({ input, send }: { input: Record<string, unknown>; send: (text: string) => void }) {
  const tickets = useTicketList("").data ?? [], agents = useAgents().data ?? [], chats = recent(useProjects().data)
  const rows = [
    ...list(input.tickets).map((id) => tickets.find((t) => t.id === id)).filter((t) => !!t).map((t) => {
      const [label, Icon, color] = STATUS[t.status] ?? STATUS.todo
      return (
        <Item key={t.id} size="sm" className="group/shown flex-nowrap rounded-none">
          <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
          <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal"><Link to={`${projectPath(t.project)}?ticket=${t.id}`} className="hover:underline">{t.title}</Link></ItemTitle></ItemContent>
          <ItemActions className="shrink-0 text-xs text-muted-foreground">
            {t.status === "todo" ? <Button size="xs" variant="ghost" onClick={() => send(`Start ${t.id}`)}><PlayIcon /> Start</Button> : label}
          </ItemActions>
        </Item>
      )
    }),
    ...list(input.threads).map((id) => chats.find((c) => c.id === id)).filter((c) => !!c).map((c) => (
      <Item key={c.id} size="sm" className="flex-nowrap rounded-none" render={<Link to={threadPath(c)} />}>
        <ItemMedia variant="icon"><ToolLogo tool={c.tool} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(c.title)}</ItemTitle></ItemContent>
        <ItemActions className="shrink-0 text-xs text-muted-foreground">{ago(c.time)}</ItemActions>
      </Item>
    )),
    ...list(input.agents).map((name) => agents.find((a) => a.name === name)).filter((a) => !!a).map((a) => (
      <Item key={a.name} size="sm" className="flex-nowrap rounded-none" render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />}>
        <ItemMedia variant="icon"><AgentMark name={a.name} busy={!!a.doing} off={a.paused} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{a.name}</ItemTitle></ItemContent>
        <ItemActions className="max-w-60 text-xs text-muted-foreground"><span className="truncate">{agentState(a).text}</span></ItemActions>
      </Item>
    )),
    ...list(input.memories).map((text) => (
      <Item key={text} size="sm" className="rounded-none"><ItemContent><p className="text-sm leading-relaxed">{text}</p></ItemContent></Item>
    )),
  ]
  return rows.length ? <Rows className="animate-in duration-300 fade-in slide-in-from-bottom-1">{rows}</Rows> : null
}

function Answer({ asked, running, send }: { asked: Asked; running: boolean; send: (text: string) => void }) {
  const uses = asked.steps.map(called).filter((u) => !!u)
  const reply = asked.steps.flatMap((s) => (s.t === "text" ? [s.text] : [])).at(-1) // what it says last is the answer
  const now = uses.at(-1)
  return (
    <li className="flex flex-col gap-3">
      <p className="max-w-[85%] self-end rounded-2xl bg-muted px-3.5 py-2 text-sm whitespace-pre-wrap">{asked.text}</p>
      {reply && <Streamdown className="text-[0.9375rem] leading-relaxed" isAnimating={running}>{reply}</Streamdown>}
      {uses.filter((u) => u.tool === "show").map((u, n) => <Shown key={n} input={u.input} send={send} />)}
      {running && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Mark className="w-5 origin-bottom animate-breathe text-live motion-reduce:animate-none" /> {now ? DOING[now.tool] ?? "Working" : "Thinking"}
        </p>
      )}
      {asked.error && <p className="text-sm text-destructive">{asked.error}</p>}
    </li>
  )
}

/** Home's conversation so far. */
export function Answers() {
  const { run, asked } = useAsk()
  const send = useAskGyoza()
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }) }, [asked])
  if (!asked.length) return null
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-6">{asked.map((a, n) => <Answer key={a.id} asked={a} running={!!run && n === asked.length - 1} send={(words) => send(words)} />)}</ol>
      <div className="flex justify-end gap-2">
        {run ? <Button variant="ghost" size="sm" onClick={stopAsk}><SquareIcon className="fill-current" /> Stop</Button>
          : <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={newAsk}>Clear</Button>}
      </div>
      <div ref={end} />
    </div>
  )
}
