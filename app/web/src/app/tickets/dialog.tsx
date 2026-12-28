import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronDownIcon } from "lucide-react"
import { useRef, useState } from "react"
import { useNavigate } from "react-router"

import { threadPath, usePlans } from "@/app/data"
import { BudgetFields, ticketSpent } from "@/app/budget"
import { ToolLogo } from "@/app/marks"
import { Attachments } from "@/app/attachments"
import { Rows } from "@/app/page"
import { RiskLine } from "@/app/risk"
import { RunReportCard } from "@/app/run-report"
import { usePeople } from "@/app/tickets/people"
import { modelReason, STATUS, ticketModel, ticketThreads, useStartTicket, useTicketThread } from "@/app/tickets/ticket"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Textarea } from "@/components/ui/textarea"
import { gyoza, type Ticket, type Tool } from "@/lib/gyoza"

function Pick({ label, value, options, onChange }: { label: string; value: string; options: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />} aria-label={label}>
        {options[value] ?? value} <ChevronDownIcon className="opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {Object.entries(options).map(([key, name]) => <DropdownMenuRadioItem closeOnClick key={key} value={key}>{name}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One ticket, saved as it is edited. */
export function TicketDialog({ ticket, onClose }: { ticket: Ticket; onClose: () => void }) {
  const queries = useQueryClient()
  const navigate = useNavigate()
  const start = useStartTicket()
  const thread = useTicketThread()(ticket)
  const threads = ticketThreads(ticket)
  const plans = usePlans()
  const people = usePeople(ticket.project).data
  const names = Object.fromEntries([...new Set([...(people?.people ?? []), ...(ticket.who ? [ticket.who] : [])])].map((n) => [n, n === people?.me ? `${n} (you)` : n]))
  const [title, setTitle] = useState(ticket.title)
  const [body, setBody] = useState(ticket.body)
  const pictures = [...new Set([...(ticket.pictures ?? []), ...(ticket.picture ? [ticket.picture] : [])])]

  // Saves run one after another, each with only the fields it changes.
  const queue = useRef(Promise.resolve<unknown>(undefined))
  const save = useMutation({
    mutationFn: (fields: Partial<Ticket>) => {
      const next = queue.current.catch(() => {}).then(() => gyoza.setTicket(ticket.id, fields))
      queue.current = next
      return next
    },
    onSuccess: () => Promise.all([queries.invalidateQueries({ queryKey: ["tickets"] }), queries.invalidateQueries({ queryKey: ["sync", ticket.project] })]),
  })
  const saveText = () => {
    const fields: Partial<Ticket> = {}
    if (title.trim() && title.trim() !== ticket.title) fields.title = title.trim()
    if (body.trim() !== ticket.body) fields.body = body.trim()
    if (Object.keys(fields).length) save.mutate(fields)
  }

  const tool = (ticket.agent || "claude") as Tool
  const agents = { claude: "Claude Code", codex: "Codex", ...(tool === "grok" || plans.data?.some((p) => p.tool === "grok" && p.signed_in) ? { grok: "Grok Build" } : {}) }
  const model = ticketModel(ticket, tool)
  const offered = Object.fromEntries(plans.data?.find((p) => p.tool === tool)?.models.map((m) => [m.id, m.name]) ?? [])
  const models = { ...(tool === "codex" && { "": "Codex's own" }), ...offered, ...(model && !offered[model] && { [model]: model }) }

  const run = useMutation({
    mutationFn: async () => {
      saveText()
      await queue.current
      await start(ticket)
    },
  })

  // A run the plan's limit stopped can start again on its own once the plan resets.
  const limited = /: limit reached/.test(ticket.note)
  const hold = useMutation({
    mutationFn: () => gyoza.sendAtReset("ticket", { ticket: ticket.id, tool, model: ticket.model }),
    onSuccess: () => queries.invalidateQueries({ queryKey: ["later"] }),
  })

  const [asking, setAsking] = useState(false)
  const remove = useMutation({
    mutationFn: async () => {
      await queue.current.catch(() => {})
      await gyoza.deleteTicket(ticket.id)
    },
    onSuccess: async () => {
      onClose()
      await Promise.all([queries.invalidateQueries({ queryKey: ["tickets"] }), queries.invalidateQueries({ queryKey: ["sync", ticket.project] })])
    },
  })

  return (
    <Dialog open onOpenChange={(open) => { if (!open) { saveText(); onClose() } }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Ticket</DialogTitle>
          <DialogDescription>Added {new Date(ticket.created * 1000).toLocaleDateString()}. {ticket.from ? `From ${ticket.from}. Read it before you start an agent on it.` : "Changes are saved as you make them."}</DialogDescription>
        </DialogHeader>
        {ticket.risk && (
          <div className="flex flex-col gap-1 rounded-xl border bg-card px-3 py-2">
            <RiskLine risk={ticket.risk} className="text-sm" />
            <p className="text-xs text-muted-foreground">Risk comes from the change's size, the paths it touches and whether tests changed.</p>
          </div>
        )}
        <Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={saveText} />
        <Textarea aria-label="Details" placeholder={"Details for the agent (optional)\n\nDone when: what you can then do"} className="max-h-72 min-h-32"
          value={body} onChange={(e) => setBody(e.target.value)} onBlur={saveText} />
        <div className="flex flex-wrap gap-2">
          <Pick label="Status" value={ticket.status} onChange={(status) => save.mutate({ status: status as Ticket["status"] })}
            options={Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [k, v[0]]))} />
          <Pick label="Given to" value={ticket.who ?? ""} options={{ "": "Nobody yet", ...names }} onChange={(who) => save.mutate({ who })} />
          <Pick label="Agent" value={tool} options={agents} onChange={(agent) => save.mutate({ agent, model: "" })} />
          <Pick label="Model" value={model} options={models} onChange={(m) => save.mutate({ model: m })} />
        </div>
        <p className="text-sm text-muted-foreground">{modelReason(ticket, tool)}</p>
        {ticket.note && <p className="text-sm text-muted-foreground">{ticket.note}</p>}
        {limited && ticket.status === "todo" && (
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" variant="outline" disabled={hold.isPending || hold.isSuccess} onClick={() => hold.mutate()}>Send at reset</Button>
            {hold.isSuccess && <span className="text-sm text-muted-foreground">Starts on its own when the plan resets.</span>}
            {hold.isError && <span className="text-sm text-destructive">{String(hold.error).replace(/^Error: /, "")}</span>}
          </div>
        )}
        <BudgetFields key={ticket.id} kind="ticket" who={ticket.id} budget={ticket.budget} spent={ticketSpent(ticket.runs)} disabled={!!ticket.from} />
        {ticket.report && <RunReportCard report={ticket.report} title={`What the last run did (${new Date(ticket.report.at * 1000).toLocaleString()})`} />}
        {pictures.length > 0 && <Attachments files={pictures} />}
        {threads.length > 0 && (
          <Rows>
            {[...threads].reverse().map((item, n) => (
              <Item key={item.chat} size="sm" className="flex-nowrap rounded-none text-left"
                render={<button type="button" onClick={() => { saveText(); navigate(threadPath({ id: item.chat })) }} />}>
                <ItemMedia variant="icon"><ToolLogo tool={item.agent as Tool} /></ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="font-normal">{item.agent === "grok" ? "Grok Build" : agents[item.agent as Tool]}</ItemTitle>
                  <ItemDescription>{n === 0 ? "Current thread" : "Earlier thread"}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </Rows>
        )}
        {(save.isError || run.isError) && (
          <p className="text-sm text-destructive">{run.isError ? "Gyoza could not start this ticket. Its project needs to be a git repo." : "Gyoza could not save that change."}</p>
        )}
        <DialogFooter>
          <Button variant="ghost" className="text-destructive sm:mr-auto" onClick={() => { remove.reset(); setAsking(true) }}>Delete</Button>
          {thread ? (
            <Button onClick={() => { saveText(); navigate(threadPath({ id: thread })) }}>Open thread</Button>
          ) : ticket.status !== "done" && (
            <Button disabled={run.isPending || !title.trim()} onClick={() => run.mutate()}>{run.isPending ? "Starting…" : "Start"}</Button>
          )}
        </DialogFooter>
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this ticket?</AlertDialogTitle>
              <AlertDialogDescription>
                {ticket.id} leaves every list{people?.on ? ", for everyone who shares these tickets" : ""}. This can't be undone. Its threads and its copy of the project stay.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {remove.isError && <p className="text-sm text-destructive">{String(remove.error).replace(/^Error: /, "")}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={(e) => { e.preventDefault(); remove.mutate() }}>
                {remove.isPending ? "Deleting…" : "Delete"}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
