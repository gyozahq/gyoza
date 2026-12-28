import { threadKey } from "@/app/thread-store"
import { Prompts, TicketPrompts } from "@/app/prompts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronRightIcon, CircleIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"
import { Streamdown } from "streamdown"

import { recent, threadPath, useAgents, useProjects, useThread } from "@/app/data"
import { Rows, Section } from "@/app/page"
import { Count } from "@/app/thread-parts"
import { TicketDialog } from "@/app/tickets/dialog"
import { STATUS, useTicketList, useTicketThread } from "@/app/tickets/ticket"
import { replyLinks } from "@/app/reply-links"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { useNow } from "@/lib/now"
import { gyoza, isLive, type Ticket } from "@/lib/gyoza"
import { describe, edited, leadOf, split } from "@/lib/steps"
import { cn } from "@/lib/utils"

export const PLANNED = "Planned: " // as in lead.py
const NEXT = "Next: "
const said = (x: unknown) => String(x).replace(/^Error: /, "")
const plain = (note: string) => note.replace(/^(Your check|Waiting|Next): /, "")

/** Something done to tickets or their copies, then everything it may have changed is read again. */
function useAct() {
  const queries = useQueryClient()
  return useMutation({
    mutationFn: (what: () => Promise<unknown>) => what(),
    onSettled: () => Promise.all(["tickets", "projects", "changes", "agents"].map((key) => queries.invalidateQueries({ queryKey: [key] }))),
  })
}

/** Why something was not done, or why a ticket did not start. */
function Problem({ act }: { act: ReturnType<typeof useAct> }) {
  if (act.isError) return <p className="text-sm text-destructive">{said(act.error)}</p>
  const held = Array.isArray(act.data) ? act.data.map(String).filter((line) => !line.includes(": started on")) : []
  return held.length ? <p className="text-sm text-muted-foreground">{held.join(". ")}</p> : null
}

/** Words for a ticket's agent: an answer to its question, or what to fix. */
function Reply({ id, placeholder, act }: { id: string; placeholder: string; act: ReturnType<typeof useAct> }) {
  const [text, setText] = useState("")
  return (
    <form className="flex gap-2" onSubmit={(e) => {
      e.preventDefault()
      if (!text.trim() || act.isPending) return
      act.mutate(() => gyoza.go([id], text.trim()), { onSuccess: () => setText("") })
    }}>
      <Input aria-label={placeholder} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" variant="outline" disabled={!text.trim() || act.isPending}>Send</Button>
    </form>
  )
}

function Card({ ticket, chat, line, children }: { ticket: Ticket; chat: string; line?: React.ReactNode; children?: React.ReactNode }) {
  const [, Icon, color] = STATUS[ticket.status] ?? STATUS.todo
  return (
    <div className="glass-card flex flex-col gap-3 rounded-2xl p-4">
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{ticket.title}</p>
          {line}
        </div>
        {chat && <Button variant="ghost" size="xs" className="text-muted-foreground" nativeButton={false} render={<Link to={threadPath({ id: chat })} />}>Open</Button>}
      </div>
      {children}
    </div>
  )
}

/** A ticket being worked on: its current step, or that its run stopped. */
function Running({ ticket, chat }: { ticket: Ticket; chat: string }) {
  const act = useAct()
  const thread = useThread(chat)
  const listed = recent(useProjects().data).find((c) => c.id === chat)
  const step = thread.data?.turns.at(-1)?.steps.findLast((s) => s.t === "tool")
  const now = useNow() / 1000
  const quiet = now - Math.max(ticket.updated, thread.data?.time ?? 0) > 600
  const stopped = quiet && !(listed && isLive(listed))
  return (
    <Card ticket={ticket} chat={chat} line={
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {!stopped && <Spinner />}
        <span className="truncate">{stopped ? "No news for a while" : step ? describe(step).title : "Starting"}</span>
      </p>
    }>
      <TicketPrompts folder={ticket.copy} thread={ticket.session || threadKey(chat)} />
      {(ticket.session || chat) && <Prompts thread={ticket.session || threadKey(chat)} />}
      {stopped && <Button size="sm" variant="outline" className="self-start" disabled={act.isPending} onClick={() => act.mutate(() => gyoza.go([ticket.id]))}>Continue</Button>}
      <Problem act={act} />
    </Card>
  )
}

/** A finished ticket: the review's verdict, what changed, and the choice to merge or send it back. */
function Review({ ticket, chat, verdict }: { ticket: Ticket; chat: string; verdict: string }) {
  const act = useAct()
  const changes = useQuery({ queryKey: ["changes", ticket.copy], queryFn: () => gyoza.changes(ticket.copy), enabled: !!ticket.copy })
  const thread = useThread(chat)
  const files = edited(thread.data?.turns.flatMap((t) => t.steps) ?? [])
  const [conflicts, setConflicts] = useState<string[]>([])
  const asks = ticket.note?.startsWith("Your check:")
  return (
    <Card ticket={ticket} chat={chat} line={<p className="text-sm text-muted-foreground">{asks ? "Needs your check before it merges" : verdict ? "Reviewed" : "Finished, not reviewed yet"}</p>}>
      {(asks || verdict) && <p className="line-clamp-6 text-sm whitespace-pre-wrap">{asks ? plain(ticket.note) : verdict}</p>}
      {!!changes.data?.files.length && (
        <div className="flex flex-wrap gap-2">
          {changes.data.files.map((f) => {
            const count = files.find((x) => x.path.endsWith(`/${f.path}`))
            return <span key={f.path} className="flex items-baseline gap-2 rounded-lg bg-muted px-2.5 py-1 text-xs">{f.path}{count && <Count {...count} />}</span>
          })}
        </div>
      )}
      <div className="flex gap-2">
        <Button size="sm" disabled={act.isPending || !ticket.copy}
          onClick={() => act.mutate(async () => setConflicts((await gyoza.merge(ticket.copy)).conflicts))}>Merge</Button>
        {chat && <Button size="sm" variant="outline" nativeButton={false} render={<Link to={threadPath({ id: chat })} />}>See the changes</Button>}
      </div>
      <Reply id={ticket.id} act={act} placeholder={asks ? "Answer, or say what to fix" : "Send it back with what to fix"} />
      {!!conflicts.length && <p className="text-sm text-destructive">Not merged. These files clash: {conflicts.join(", ")}. Send it back to sort them out.</p>}
      <Problem act={act} />
    </Card>
  )
}

/** A ticket that was started and is not running: why, and a way on. */
function Stuck({ ticket, chat }: { ticket: Ticket; chat: string }) {
  const act = useAct()
  const queued = ticket.note.startsWith(NEXT)
  return (
    <Card ticket={ticket} chat={chat} line={<p className="line-clamp-4 text-sm whitespace-pre-wrap text-wait">{queued ? "Waits for its turn" : plain(ticket.note)}</p>}>
      {!queued && (
        <>
          <Button size="sm" variant="outline" className="self-start" disabled={act.isPending} onClick={() => act.mutate(() => gyoza.go([ticket.id]))}>Try again</Button>
          <Reply id={ticket.id} act={act} placeholder="Answer, or add a note" />
        </>
      )}
      <Problem act={act} />
    </Card>
  )
}

function Done({ ticket, chat }: { ticket: Ticket; chat: string }) {
  const thread = useThread(chat)
  const reply = split(thread.data?.turns.at(-1)?.steps ?? []).reply
  return (
    <Card ticket={ticket} chat={chat} line={<p className="text-sm text-good">Done</p>}>
      {reply && <Streamdown components={replyLinks} className="text-sm leading-relaxed">{leadOf(reply).lead || reply.slice(0, 400)}</Streamdown>}
    </Card>
  )
}

/** The plan waiting for a go. Each part opens to be edited first. */
function Plan({ parts }: { parts: Ticket[] }) {
  const act = useAct()
  const [open, setOpen] = useState("")
  const [ask, choose] = useState(localStorage.getItem("pick:access") === "ask")
  const editing = parts.find((t) => t.id === open)
  return (
    <Section title="The plan">
      <Rows>
        {parts.map((t) => (
          <Item key={t.id} size="sm" className="flex-nowrap rounded-none">
            <ItemMedia variant="icon"><CircleIcon className="text-muted-foreground" /></ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="font-normal">{t.title}</ItemTitle>
              <ItemDescription className="line-clamp-2">{t.body}</ItemDescription>
            </ItemContent>
            <ItemActions className="shrink-0 text-xs text-muted-foreground">
              {t.agent === "codex" ? "Codex" : "Claude"}
              <Button size="xs" variant="ghost" onClick={() => setOpen(t.id)}>Edit</Button>
            </ItemActions>
          </Item>
        ))}
      </Rows>
      <label className="text-sm"><input type="checkbox" checked={ask} onChange={e => choose(e.target.checked)} /> Ask first</label>
      <Button size="sm" className="self-start" disabled={act.isPending} onClick={() => act.mutate(() => gyoza.go(parts.map((t) => t.id), "", ask ? "ask" : "edit"))}>
        {act.isPending ? "Starting…" : "Start"}
      </Button>
      <Problem act={act} />
      {editing && <TicketDialog key={editing.id} ticket={editing} onClose={() => setOpen("")} />}
    </Section>
  )
}

const RECENT = 2 // finished tickets shown before the rest fold away

/** A thread a chat started: one line, which opens to its progress, result and choices. */
export function StartedThread({ id }: { id: string }) {
  const ticket = useTicketList("").data?.find((t) => t.id === id)
  const chat = useTicketThread()
  const [open, setOpen] = useState(false)
  if (!ticket) return null
  const at = chat(ticket)
  const [label, Icon, color] = STATUS[ticket.status] ?? STATUS.todo
  const waits = ticket.status === "todo"
  return (
    <div className="flex flex-col gap-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 rounded-xl border bg-card px-4 py-2.5 text-left text-sm hover:bg-muted">
        {ticket.status === "doing" ? <Spinner /> : <Icon className={cn("size-4 shrink-0", color)} />}
        <span className="min-w-0 flex-1 truncate">{ticket.title}</span>
        {ticket.agent && <span className="text-xs text-muted-foreground">{ticket.agent === "codex" ? "Codex" : "Claude"}</span>}
        <span className="text-xs text-muted-foreground">{waits ? "Waiting" : label}</span>
        <ChevronRightIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open && (ticket.status === "doing" ? <Running ticket={ticket} chat={at} /> : ticket.status === "review" ? <Review ticket={ticket} chat={at} verdict="" />
        : waits ? <Stuck ticket={ticket} chat={at} /> : <Done ticket={ticket} chat={at} />)}
    </div>
  )
}

/** The project's work as it stands, shown under the conversation. */
export function Work({ folder }: { folder: string }) {
  const tickets = useTicketList(folder).data ?? []
  const lead = useAgents().data?.find((a) => a.project === folder && a.lead)
  const threadOf = useTicketThread()
  const [all, setAll] = useState(false)
  const oldest = (a: Ticket, b: Ticket) => a.created - b.created
  const mine = tickets.filter((t) => !t.from).sort(oldest)
  const plan = mine.filter((t) => t.status === "todo" && t.note?.startsWith(PLANNED))
  const live = mine.filter((t) => t.status === "doing" || t.status === "review" || (t.status === "todo" && t.note && !t.note.startsWith(PLANNED)))
  const now = useNow() / 1000
  const done = mine.filter((t) => t.status === "done" && t.copy && now - t.updated < 86400).sort((a, b) => a.updated - b.updated)
  const verdict = (id: string) => {
    const row = lead?.log.findLast((r) => r.kind === "worker" && r.title.startsWith(`Review ${id}:`))
    return row?.kind === "worker" ? row.result : ""
  }
  return (
    <>
      {!all && done.length > RECENT && (
        <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => setAll(true)}>{done.length - RECENT} more finished today</Button>
      )}
      {(all ? done : done.slice(-RECENT)).map((t) => <Done key={t.id} ticket={t} chat={threadOf(t)} />)}
      {live.map((t) =>
        t.status === "doing" ? <Running key={t.id} ticket={t} chat={threadOf(t)} />
          : t.status === "review" ? <Review key={t.id} ticket={t} chat={threadOf(t)} verdict={verdict(t.id)} />
            : <Stuck key={t.id} ticket={t} chat={threadOf(t)} />)}
      {plan.length > 0 && <Plan parts={plan} />}
    </>
  )
}
