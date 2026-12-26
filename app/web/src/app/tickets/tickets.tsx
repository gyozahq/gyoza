import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { useState } from "react"
import { useSearchParams } from "react-router"

import { Rows, Section } from "@/app/page"
import { useUsed } from "@/app/thread-list"
import { TicketDialog } from "@/app/tickets/dialog"
import { Person, Sharing } from "@/app/tickets/sharing"
import { STATUS, useStartTicket, useTicketList, useTicketThread } from "@/app/tickets/ticket"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { gyoza, usedText, type Ticket } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

function TicketRow({ ticket, onOpen }: { ticket: Ticket; onOpen: () => void }) {
  const [, Icon, color] = STATUS[ticket.status] ?? STATUS.todo
  const used = useUsed().data?.tickets[ticket.id]
  const thread = useTicketThread()(ticket)
  const start = useStartTicket()
  const run = useMutation({ mutationFn: () => start(ticket) })
  return (
    <div className="flex items-center">
      <Item size="sm" className="flex-nowrap rounded-none text-left" render={<button type="button" onClick={onOpen} />}>
        <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-1 font-normal">{ticket.title}</ItemTitle>
          {(ticket.note || run.isError) && (
            <ItemDescription className={cn("line-clamp-1", run.isError && "text-destructive")}>{run.isError ? "Could not start. The project needs to be a git repo." : ticket.note}</ItemDescription>
          )}
        </ItemContent>
        {ticket.who && <Person name={ticket.who} />}
        {used && <ItemActions className="shrink-0 text-xs text-muted-foreground">{usedText(used)}</ItemActions>}
      </Item>
      {ticket.status === "todo" && !thread && (
        <Button variant="outline" size="sm" className="mr-3" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? "Starting…" : "Start"}
        </Button>
      )}
    </div>
  )
}

/** A project's tickets by status, with the done ones folded. The open one is named in the address. */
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

  const of = (status: Ticket["status"]) => (tickets.data ?? []).filter((t) => t.status === status).sort((a, b) => b.updated - a.updated)
  const rows = (list: Ticket[]) => <Rows>{list.map((t) => <TicketRow key={t.id} ticket={t} onOpen={() => show(t.id)} />)}</Rows>
  const done = of("done")

  return (
    <Section title="Tickets" action={<Sharing folder={folder} />}>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim() && !add.isPending) add.mutate() }}>
        <Input aria-label="New ticket" placeholder="New ticket: what needs doing?" className="bg-card" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Button type="submit" variant="outline" disabled={!title.trim() || add.isPending}><PlusIcon /> Add</Button>
      </form>
      {add.isError && <p className="text-sm text-destructive">Gyoza could not add the ticket.</p>}
      {tickets.isError && <p className="text-sm text-destructive">Gyoza could not read the tickets.</p>}
      {tickets.isPending && <Skeleton className="h-24" />}
      {tickets.data?.length === 0 && (
        <Empty className="border">
          <EmptyHeader><EmptyTitle>No tickets yet</EmptyTitle><EmptyDescription>Type a title above to add the first one.</EmptyDescription></EmptyHeader>
        </Empty>
      )}
      {(["review", "doing", "todo"] as const).map((status) => of(status).length > 0 && (
        <div key={status} className="flex flex-col gap-1.5 pt-2">
          <h3 className="text-xs text-muted-foreground">{STATUS[status][0]}</h3>
          {rows(of(status))}
        </div>
      ))}
      {done.length > 0 && (
        <Collapsible className="flex flex-col gap-1.5 pt-2">
          <CollapsibleTrigger className="group flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground">
            <ChevronRightIcon className="size-3 group-data-panel-open:rotate-90" /> Done ({done.length})
          </CollapsibleTrigger>
          <CollapsibleContent>{rows(done)}</CollapsibleContent>
        </Collapsible>
      )}
      {open && <TicketDialog key={open.id} ticket={open} onClose={() => show()} />}
    </Section>
  )
}
