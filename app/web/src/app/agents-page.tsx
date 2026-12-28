import { BotIcon, LayoutGridIcon } from "lucide-react"
import { Link } from "react-router"

import { Failed } from "@/app/agents/details"
import { NewAgentDialog } from "@/app/agents/new-agent-dialog"
import { status } from "@/app/agents/words"
import { projectName, useAgents } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { Page, Rows } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { madeAgents } from "@/lib/agents"
import { paired } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

export function AgentsPage() {
  const all = useAgents()
  const made = madeAgents(all.data ?? [])
  const agents = { ...all, data: all.data && [...made.own, ...made.inProjects] }
  return (
    <Page title="Agents" about="Each one keeps at a job on a schedule, on your own plan." action={
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" nativeButton={false} render={<Link to="/templates" />}><LayoutGridIcon /> Browse templates</Button>
        {!paired && <NewAgentDialog />}
      </div>
    }>
      {agents.isPending && <div className="flex flex-col gap-2">{[0, 1, 2].map((n) => <Skeleton key={n} className="h-20 rounded-xl" />)}</div>}
      <Failed what="Your agents could not be read." error={agents.error} />
      {agents.data?.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BotIcon /></EmptyMedia>
            <EmptyTitle>No agents yet</EmptyTitle>
            <EmptyDescription>{paired ? "Browse templates here, or make an agent on your host." : "Pick a template or start from scratch with New agent."}</EmptyDescription>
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
    </Page>
  )
}
