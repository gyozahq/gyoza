import { BotIcon } from "lucide-react"
import { Link } from "react-router"

import { Failed } from "@/app/agents/details"
import { NewAgentDialog } from "@/app/agents/new-agent-dialog"
import { status } from "@/app/agents/words"
import { projectName, useAgents } from "@/app/data"
import { useKept } from "@/app/knowledge/data"
import { AgentMark } from "@/app/marks"
import { Page, Rows } from "@/app/page"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { madeAgents } from "@/lib/agents"
import { gyoza, paired } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

/** Ready-made agents to start from. Without a network and a saved copy there are none to show. */
function Templates() {
  const templates = useKept("templates", gyoza.templates, ["templates"], 3600_000)
  if (paired || !templates.data?.length) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium text-muted-foreground">Start from a template</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.data.map((t) => (
          <NewAgentDialog key={t.id} template={t}>
            <button type="button" className="flex flex-col items-start gap-2 rounded-xl border bg-card p-4 text-left hover:bg-accent">
              <AgentMark name={t.id} className="w-10" />
              <span className="font-medium">{t.name}</span>
              <span className="text-sm text-muted-foreground">{t.about}</span>
            </button>
          </NewAgentDialog>
        ))}
      </div>
    </section>
  )
}

export function AgentsPage() {
  const all = useAgents()
  const made = madeAgents(all.data ?? [])
  const agents = { ...all, data: all.data && [...made.own, ...made.inProjects] }
  return (
    <Page title="Agents" about="Each one keeps at a job on a schedule, on your own plan." action={paired ? undefined : <NewAgentDialog />}>
      {agents.isPending && <div className="flex flex-col gap-2">{[0, 1, 2].map((n) => <Skeleton key={n} className="h-20 rounded-xl" />)}</div>}
      <Failed what="Your agents could not be read." error={agents.error} />
      {agents.data?.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BotIcon /></EmptyMedia>
            <EmptyTitle>No agents yet</EmptyTitle>
            <EmptyDescription>{paired ? "Make one on your Mac." : "Start one with New agent to keep work going while you are away."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {!!agents.data?.length && (
        <Rows>
          {agents.data.map((a) => {
            const s = status(a)
            return (
              <Item key={a.name} className="flex-nowrap rounded-none" render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />}>
                <ItemMedia><AgentMark name={a.name} busy={s.tone === "busy"} off={a.paused || s.tone === "wait"} className="w-9" /></ItemMedia>
                <ItemContent className="min-w-0 gap-0.5">
                  <ItemTitle>{a.name}</ItemTitle>
                  <ItemDescription className="line-clamp-1">{a.project && `In ${projectName(a.project)} · `}{a.goal}</ItemDescription>
                  <p className={cn("text-xs text-muted-foreground", s.tone === "busy" && "text-live", s.tone === "wait" && "text-wait")}>{s.text}</p>
                </ItemContent>
              </Item>
            )
          })}
        </Rows>
      )}
      <Templates />
    </Page>
  )
}
