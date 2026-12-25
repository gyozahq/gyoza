import { useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon, ChevronDownIcon, PlayIcon, SquareIcon, SquarePenIcon, TextQuoteIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"
import { Streamdown } from "streamdown"

import { ask, called, closeAsk, dropPicked, newAsk, openAsk, stopAsk, useAsk, type Asked } from "@/app/ask-store"
import { agentState, projectPath, recent, threadPath, useAgents, useLimits, usePlans, useProjects } from "@/app/data"
import { AgentMark, Mark, ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { format, useChord, useEscape, useShortcut } from "@/app/shortcuts"
import { STATUS, useTicketList } from "@/app/tickets/ticket"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Kbd } from "@/components/ui/kbd"
import { ago, chatTitle, type Tool } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const DOING: Record<string, string> = {
  find_tickets: "Looking through tickets", read_ticket: "Reading the ticket", add_ticket: "Adding a ticket", change_ticket: "Changing the ticket",
  run_ticket: "Starting work", list_projects: "Looking at your projects", find_threads: "Looking through threads", read_thread: "Reading the thread",
  find_knowledge: "Looking through memory and knowledge", remember: "Remembering", correct: "Noting the correction", list_agents: "Checking your agents",
  message_agent: "Writing to the agent", pause_agent: "Changing the agent", watch_ci: "Setting the CI watch", open_page: "Opening it", show: "Bringing it up",
}
const PAGES = ["threads", "knowledge", "memory", "learning", "agents", "settings"]

/** What is on screen in words, and what people often want there. */
function useHere(): { about: string; name: string; ideas: string[] } {
  const { pathname, search } = useLocation()
  const chats = recent(useProjects().data)
  const [, page = "", raw = ""] = pathname.split("/")
  const id = decodeURIComponent(raw)
  const ticket = new URLSearchParams(search).get("ticket")
  if (page === "project" && ticket) return { about: `ticket ${ticket} in project ${id}`, name: ticket, ideas: ["Is this ready to start?", "Start this", "What touches the same code?"] }
  if (page === "project") return { about: `the project ${id}`, name: id.split("/").pop() ?? id, ideas: ["What should be done next?", "Start the most important ticket", "What was finished lately?"] }
  if (page === "thread") {
    const title = chatTitle(chats.find((c) => c.id === id)?.title)
    return { about: `the thread ${id} (${title})`, name: "this thread", ideas: ["Sum this up", "Add a ticket for what is left", "Have I solved this before?"] }
  }
  if (page === "screen") return { about: `the split screen of project ${id}`, name: id.split("/").pop() || "this screen", ideas: ["What is running?", "What needs me today?"] }
  if (page === "agent") return { about: `the persistent agent ${id}`, name: id, ideas: ["What has it done lately?", "Is it stuck?", "Pause it"] }
  if (page === "agents") return { about: "the Agents page", name: "your agents", ideas: ["What is everyone doing?", "Is anyone stuck?"] }
  if (page === "memory") return { about: "the Memory page", name: "your memory", ideas: ["How do I like replies written?", "What do you know about my projects?"] }
  if (page === "knowledge") return { about: "the Knowledge page", name: "your knowledge", ideas: ["What are my goals right now?", "Which skills do agents have?"] }
  if (page === "learning") return { about: "the Learning page", name: "what was learned", ideas: ["What did you learn about me lately?", "What have I corrected most?"] }
  if (page) return { about: `the ${page} page`, name: page, ideas: ["What needs me today?"] }
  return { about: "Home", name: "everything", ideas: ["What needs me today?", "What is running?", "What did I leave unfinished?"] }
}

/** Sends a message to Gyoza about the page on screen. */
export function useAskHere() {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const { about } = useHere()
  const agents = useAgents().data, tickets = useTicketList("").data
  const plans = usePlans().data, limits = useLimits().data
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
  return (text: string) => {
    const signedIn = (plans ?? []).filter((p) => p.signed_in && p.tool !== "grok").map((p) => p.tool)
    const last = localStorage.getItem("pick:last") as Tool | null
    const order = [last, "claude", "codex"].filter((t): t is Tool => !!t && signedIn.includes(t as Tool))
    void ask(text, { about, queries, go, tool: order.find((t) => !limits?.[t]) ?? order[0] ?? "claude" })
  }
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

/** One box on every page. It knows what you are looking at and can act on it. */
export function Ask() {
  const { open, run, asked, picked } = useAsk()
  const here = useHere()
  const send = useAskHere()
  const { pathname } = useLocation()
  const keys = useChord("ask")
  const [text, setText] = useState("")
  const box = useRef<HTMLTextAreaElement>(null), end = useRef<HTMLDivElement>(null)
  useShortcut("ask", () => (open ? closeAsk() : openAsk()))
  useEscape(open, closeAsk)
  useEffect(() => { if (open) box.current?.focus() }, [open])
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }) }, [asked, open])

  const submit = (words: string) => {
    if (!words.trim() || run) return
    setText("")
    send(words.trim())
  }
  // Pages that already have a message box keep the bottom of the screen for it.
  const boxed = pathname === "/" || /^\/(thread|agent|screen)\//.test(pathname)
  if (!open && boxed && !run) return null
  if (!open) return (
    <button type="button" onPointerDown={(e) => { e.preventDefault(); openAsk() }} onClick={openAsk}
      className="absolute bottom-5 left-1/2 z-30 flex h-11 w-80 max-w-[calc(100%-3rem)] -translate-x-1/2 items-center gap-2.5 rounded-full px-4 text-sm text-muted-foreground transition-[width,color] duration-200 glass-thick hover:w-96 hover:text-foreground">
      <Mark className={cn("w-5", run && "origin-bottom animate-breathe text-live motion-reduce:animate-none")} />
      <span className="truncate">{run ? "Working on it" : `Ask about ${here.name}, or say what to do`}</span>
      <Kbd className="ml-auto bg-transparent">{format(keys)}</Kbd>
    </button>
  )
  return (
    <section aria-label="Ask Gyoza" className="absolute bottom-5 left-1/2 z-30 flex max-h-[min(44rem,calc(100%-4rem))] w-[42rem] max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col rounded-3xl glass-thick animate-in duration-200 fade-in slide-in-from-bottom-3">
      <header className="flex items-center gap-1 px-3 pt-2.5 pl-4 text-xs text-muted-foreground">
        <span className="mr-auto truncate">Looking at {here.name}</span>
        {asked.length > 0 && <Button variant="ghost" size="icon-xs" disabled={!!run} onClick={newAsk} aria-label="Start over" title="Start over"><SquarePenIcon /></Button>}
        <Button variant="ghost" size="icon-xs" onClick={closeAsk} aria-label="Close" title="Close"><ChevronDownIcon /></Button>
      </header>
      {asked.length > 0 && (
        <div className="min-h-0 overflow-y-auto px-4 pt-2 scrollbar-thin">
          <ol className="flex flex-col gap-6 pb-3">{asked.map((a, n) => <Answer key={a.id} asked={a} running={!!run && n === asked.length - 1} send={submit} />)}</ol>
          <div ref={end} />
        </div>
      )}
      {!asked.length && (
        <div className="flex flex-wrap gap-1.5 px-4 pt-2">
          {here.ideas.map((idea) => <Button key={idea} variant="secondary" size="sm" className="rounded-full font-normal" onClick={() => submit(idea)}>{idea}</Button>)}
        </div>
      )}
      {picked && (
        <p className="mx-4 mt-3 flex items-center gap-2 rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">
          <TextQuoteIcon className="size-3.5 shrink-0" /><span className="truncate">{picked}</span>
          <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={dropPicked} aria-label="Leave out the selected text"><XIcon /></Button>
        </p>
      )}
      <form className="flex items-end gap-2 p-2.5 pl-4" onSubmit={(e) => { e.preventDefault(); submit(text) }}>
        <textarea ref={box} rows={1} value={text} onChange={(e) => setText(e.target.value)} aria-label="Ask Gyoza" placeholder="Ask, or say what to do"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(text) } }}
          className="field-sizing-content max-h-40 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-[0.9375rem] outline-none placeholder:text-muted-foreground" />
        {run ? <Button type="button" size="icon-sm" variant="secondary" className="rounded-full" onClick={stopAsk} aria-label="Stop"><SquareIcon className="fill-current" /></Button>
          : <Button type="submit" size="icon-sm" className="rounded-full" disabled={!text.trim()} aria-label="Send"><ArrowUpIcon /></Button>}
      </form>
    </section>
  )
}
