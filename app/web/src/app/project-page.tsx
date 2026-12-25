import { CircleCheckIcon, CircleDashedIcon, CircleDotIcon, CircleIcon } from "lucide-react"
import { useNavigate, useParams } from "react-router"

import { Composer } from "@/app/composer"
import { agentState, useAgents, useProjects, useTickets } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { PageHeader } from "@/app/page-header"
import { ThreadList } from "@/app/thread-list"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import type { Ticket } from "@/lib/gyoza"

const STATUS = {
  review: ["In review", CircleDotIcon, "text-wait"], doing: ["Working", CircleDashedIcon, "text-foreground"],
  todo: ["To do", CircleIcon, "text-muted-foreground"], done: ["Done", CircleCheckIcon, "text-good"],
} as const

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="flex flex-col gap-2.5"><h2 className="text-sm font-medium text-muted-foreground">{title}</h2>{children}</section>
}

function TicketRow({ ticket }: { ticket: Ticket }) {
  const [label, Icon, color] = STATUS[ticket.status] ?? STATUS.todo
  return (
    <Item size="sm" className="rounded-none">
      <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
      <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{ticket.title}</ItemTitle></ItemContent>
      <ItemActions className="text-xs text-muted-foreground">{label}</ItemActions>
    </Item>
  )
}

export function ProjectPage() {
  const path = decodeURIComponent(useParams().path!)
  const navigate = useNavigate()
  const project = useProjects().data?.find((p) => p.path === path)
  const lead = useAgents().data?.find((a) => a.project === path)
  const order = Object.keys(STATUS)
  const tickets = [...(useTickets(path).data ?? [])].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
  const name = path.split("/").pop()

  return (
    <>
      <PageHeader title={name} />
      <div className="flex-1 overflow-y-auto px-6 scrollbar-thin">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 pt-8 pb-12">
          <Composer placeholder={`Ask about ${name}, or describe what you want done`}
            onSend={(m) => navigate(`/thread/${encodeURIComponent(`new:${crypto.randomUUID()}`)}`, { state: { ...m, folder: path } })} />
          {lead && (
            <Section title="Lead">
              <Item variant="outline" className="bg-card">
                <ItemMedia><AgentMark name={lead.name} busy={!!lead.doing} className="w-8" /></ItemMedia>
                <ItemContent><ItemTitle>{lead.name}</ItemTitle><ItemDescription>{agentState(lead).text}</ItemDescription></ItemContent>
              </Item>
            </Section>
          )}
          {tickets.length > 0 && (
            <Section title="Tickets">
              <ItemGroup className="gap-0 divide-y overflow-hidden rounded-xl border bg-card">{tickets.filter((t) => t.status !== "done").map((t) => <TicketRow key={t.id} ticket={t} />)}</ItemGroup>
            </Section>
          )}
          {!!project?.chats.length && <Section title="Threads"><ThreadList chats={project.chats.slice(0, 20)} /></Section>}
        </div>
      </div>
    </>
  )
}
