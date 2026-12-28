import { useMutation, useQueryClient } from "@tanstack/react-query"
import { PencilIcon, PlusIcon } from "lucide-react"
import { useState } from "react"
import { useNavigate, useSearchParams } from "react-router"

import { threadPath } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { useUsed } from "@/app/thread-list-data"
import { TicketDialog } from "@/app/tickets/dialog"
import { Person, Sharing } from "@/app/tickets/sharing"
import { STATUS, useStartTicket, useTicketList, useTicketThread } from "@/app/tickets/ticket"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { gyoza, usedText, type Ticket, type Tool } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const COLUMNS = ["todo", "doing", "review", "done"] as const
const DONE = 15 // done cards shown before the rest are asked for

const ranText = (ms: number) => ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : ms > 0 ? `${Math.round(ms / 1000)}s` : ""

function Card({ ticket, place, onOpen }: { ticket: Ticket; place: boolean; onOpen: () => void }) {
  const used = useUsed().data?.tickets[ticket.id]
  const ran = ranText(ticket.runs?.reduce((ms, run) => ms + (run.ms ?? 0), 0) ?? 0)
  const navigate = useNavigate()
  const thread = useTicketThread()(ticket)
  const start = useStartTicket()
  const run = useMutation({ mutationFn: () => start(ticket) })
  const tool = (ticket.agent || "claude") as Tool
  const note = run.isError ? "Could not start. The project needs to be a git repo." : ticket.status === "done" ? "" : ticket.note
  return (
    <li className="group/card relative flex flex-col gap-1.5 rounded-xl p-3 glass-card" draggable
      onDragStart={(e) => { e.dataTransfer.setData("text/gyoza-ticket", ticket.id); e.dataTransfer.effectAllowed = "move" }}>
      <span className={cn("truncate text-xs text-muted-foreground", thread && "max-md:min-h-8 max-md:pr-10")}>{ticket.id}{place && ` · ${ticket.project.split("/").pop()}`}</span>
      <button type="button" onClick={() => (thread ? navigate(threadPath({ id: thread })) : onOpen())} className="line-clamp-3 text-left text-sm outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring">{ticket.title}</button>
      {thread && (
        <Button variant="ghost" size="icon-xs" className="absolute top-2 right-2 z-10 text-muted-foreground opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100"
          onClick={onOpen} aria-label={`Details of ${ticket.id}`} title="Details"><PencilIcon /></Button>
      )}
      {note && <p className={cn("line-clamp-2 text-xs text-muted-foreground", run.isError && "text-destructive")}>{note}</p>}
      <div className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
        <ToolLogo tool={tool} />
        {used && <span>{usedText(used)}</span>}
        {ran && <span title="Time spent running this ticket">{ran}</span>}
        {ticket.who && <Person name={ticket.who} className="ml-auto" />}
        {ticket.status === "todo" && !thread && (
          <Button variant="outline" size="xs" className="relative z-10 ml-auto" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? "Starting…" : "Start"}</Button>
        )}
      </div>
    </li>
  )
}

function Column({ status, list, place, onOpen, onDrop }: { status: Ticket["status"]; list: Ticket[]; place: boolean; onOpen: (id: string) => void; onDrop?: (id: string) => void }) {
  const [name, Icon, color] = STATUS[status]
  const [over, setOver] = useState(false)
  const [all, setAll] = useState(false)
  const shown = status === "done" && !all ? list.slice(0, DONE) : list
  return (
    <section aria-label={name} className={cn("flex min-w-56 flex-1 flex-col gap-2 rounded-2xl p-1.5 max-md:min-w-0", over && "bg-muted/50")}
      onDragOver={(e) => { if (onDrop && e.dataTransfer.types.includes("text/gyoza-ticket")) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); const id = e.dataTransfer.getData("text/gyoza-ticket"); if (id && onDrop) { e.preventDefault(); onDrop(id) } }}>
      <h3 className="flex items-center gap-2 px-1.5 text-sm font-medium"><Icon className={cn("size-4", color)} /> {name} <span className="font-normal text-muted-foreground">{list.length}</span></h3>
      <ul className="flex flex-col gap-2">{shown.map((t) => <Card key={t.id} ticket={t} place={place} onOpen={() => onOpen(t.id)} />)}</ul>
      {shown.length < list.length && <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => setAll(true)}>Show all {list.length}</Button>}
    </section>
  )
}

/** Tickets as a board, for one project or all of them. The open one is named in the address. */
export function Tickets({ folder }: { folder: string }) {
  const queries = useQueryClient()
  const tickets = useTicketList(folder)
  const [params, setParams] = useSearchParams()
  const [title, setTitle] = useState("")
  const open = tickets.data?.find((t) => t.id === params.get("ticket"))
  const show = (id?: string) => setParams(id ? { ticket: id } : {}, { replace: true })

  const add = useMutation({
    mutationFn: () => gyoza.addTicket(folder, title.trim()),
    onSuccess: async () => {
      setTitle("")
      await queries.invalidateQueries({ queryKey: ["tickets"] })
    },
  })

  // Only an agent's run makes a ticket "Working", so nothing can be dropped there.
  const move = useMutation({
    mutationFn: ({ id, status }: { id: string; status: Ticket["status"] }) => gyoza.setTicket(id, { status }),
    onSuccess: () => queries.invalidateQueries({ queryKey: ["tickets"] }),
  })
  const of = (status: Ticket["status"]) => (tickets.data ?? []).filter((t) => t.status === status).sort((a, b) => b.updated - a.updated)

  return (
    <div className="flex flex-col gap-3">
      {folder && (
        <form className="flex items-center gap-2 max-md:flex-wrap" onSubmit={(e) => { e.preventDefault(); if (title.trim() && !add.isPending) add.mutate() }}>
          <Input aria-label="New ticket" placeholder="New ticket: what needs doing?" className="bg-card max-md:basis-full" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Button type="submit" variant="outline" disabled={!title.trim() || add.isPending}><PlusIcon /> Add</Button>
          <Sharing folder={folder} />
        </form>
      )}
      {add.isError && <p className="text-sm text-destructive">Gyoza could not add the ticket.</p>}
      {move.isError && <p className="text-sm text-destructive">Gyoza could not move the ticket.</p>}
      {tickets.isError && <p className="text-sm text-destructive">Gyoza could not read the tickets.</p>}
      {tickets.isPending && <Skeleton className="h-24" />}
      {tickets.data?.length === 0 && (
        <Empty className="border">
          <EmptyHeader><EmptyTitle>No tickets yet</EmptyTitle><EmptyDescription>{folder ? "Type a title above to add the first one." : "Open a project and add the first one."}</EmptyDescription></EmptyHeader>
        </Empty>
      )}
      {!!tickets.data?.length && (
        <div className="-mx-1.5 flex items-start gap-1.5 overflow-x-auto pb-2 scrollbar-thin max-md:flex-col max-md:items-stretch">
          {COLUMNS.map((status) => (
            <Column key={status} status={status} list={of(status)} place={!folder} onOpen={show}
              onDrop={status === "doing" ? undefined : (id) => { if (tickets.data.find((t) => t.id === id)?.status !== status) move.mutate({ id, status }) }} />
          ))}
        </div>
      )}
      {open && <TicketDialog key={open.id} ticket={open} onClose={() => show()} />}
    </div>
  )
}
