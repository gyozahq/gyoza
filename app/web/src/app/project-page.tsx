import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, Navigate, useParams, useSearchParams } from "react-router"

import { AgentSetup } from "@/app/agent-setup"
import { NewAgentDialog } from "@/app/agents/new-agent-dialog"
import { Automations } from "@/app/automations"
import { Composer } from "@/app/composer"
import { agentState, projectPath, useAgents, useProjects, useNewThread } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { PageHeader } from "@/app/page-header"
import { ThreadList } from "@/app/thread-list"
import { inOrder } from "@/app/thread-list-data"
import { useTicketList } from "@/app/tickets/ticket"
import { Tickets } from "@/app/tickets/tickets"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { gyoza, isCopy, paired } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

/** The command that runs in each new copy of this project. */
function CopySetup({ folder }: { folder: string }) {
  const queries = useQueryClient()
  const saved = useQuery({ queryKey: ["setup", folder], queryFn: () => gyoza.setup(folder) })
  const [command, setCommand] = useState<string>()
  const value = command ?? saved.data?.setup ?? ""
  const save = useMutation({
    mutationFn: () => gyoza.setup(folder, value),
    onSuccess: (data) => {
      setCommand(undefined)
      queries.setQueryData(["setup", folder], data)
    },
  })
  if (saved.isPending) return <Skeleton className="h-16" />
  if (saved.isError) return <p className="text-sm text-destructive">Could not read the copy setup command.</p>
  return (
    <Section title="Copy setup">
      <p className="text-sm text-muted-foreground">Runs in each new copy of this project. Leave it empty for none.</p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Input aria-label="Copy setup command" placeholder="npm install" className="bg-card" value={value} onChange={(e) => setCommand(e.target.value)} />
        <Button type="submit" variant="outline" disabled={save.isPending || value === (saved.data?.setup ?? "")}>Save</Button>
      </form>
      {save.isError && <p role="alert" className="text-sm text-destructive">{String(save.error).replace(/^Error: /, "")}</p>}
    </Section>
  )
}

/** How the to-do list gets worked: pause it, and whether merged work is pushed. */
function Running({ folder }: { folder: string }) {
  const queries = useQueryClient()
  const lead = useAgents().data?.find((a) => a.project === folder && a.lead)
  const act = useMutation({
    mutationFn: (what: () => Promise<unknown>) => what(),
    onSettled: () => queries.invalidateQueries({ queryKey: ["agents"] }),
  })
  if (!lead) return null
  const last = lead.log?.findLast((r) => r.kind === "lead")
  return (
    <Section title="How work runs" action={
      <div className="flex gap-2">
        <Button variant="ghost" size="sm" nativeButton={false} render={<Link to={`/agent/${encodeURIComponent(lead.name)}`} />}>History</Button>
        <Button variant="ghost" size="sm" onClick={() => act.mutate(() => gyoza.agentPause(lead.name, !lead.paused))}>{lead.paused ? "Resume" : "Pause"}</Button>
      </div>
    }>
      <p className="text-sm text-muted-foreground">
        Gyoza reviews finished work and merges what passes. {lead.paused ? "Paused." : lead.doing || last?.note || ""}
      </p>
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <Switch checked={!!lead.push} onCheckedChange={(push) => act.mutate(() => gyoza.agentPush(lead.name, push))} />
        Push after merging
      </label>
      {act.isError && <p className="text-sm text-destructive">That did not work. Try again.</p>}
    </Section>
  )
}

/** Agents that repeat on a timer and keep their memory. */
function Scheduled() {
  const agents = useAgents()
  const standing = agents.data?.filter((a) => !a.project) ?? []
  return (
    <Section title="Scheduled" action={paired ? undefined : <NewAgentDialog />}>
      {agents.isPending && <Skeleton className="h-20" />}
      {agents.isError && <p className="text-sm text-destructive">Gyoza could not read your agents.</p>}
      {agents.data && !standing.length && (
        <Empty className="border">
          <EmptyHeader><EmptyTitle>Nothing scheduled</EmptyTitle><EmptyDescription>{paired ? "Make one on your Mac." : "Make one to keep watching or researching something on a timer."}</EmptyDescription></EmptyHeader>
        </Empty>
      )}
      {!!standing.length && (
        <Rows>
          {standing.map((a) => (
            <Item key={a.name} className="flex-nowrap rounded-none" render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />}>
              <ItemMedia><AgentMark name={a.name} busy={!!a.doing} off={a.paused} className="w-8" /></ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>{a.name}</ItemTitle>
                <ItemDescription className="line-clamp-1">{agentState(a).text} · {a.goal}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </Rows>
      )}
    </Section>
  )
}

const TABS = [["chats", "Chats"], ["todo", "To-do"], ["automations", "Automations"], ["scheduled", "Scheduled"]] as const

export function ProjectPage() {
  const path = decodeURIComponent(useParams().path!)
  const projects = useProjects()
  const [older, setOlder] = useState(false)
  const full = useQuery({ queryKey: ["projects", "older"], queryFn: gyoza.allProjects, enabled: older })
  const project = ((older ? full.data : undefined) ?? projects.data)?.find((p) => p.path === path)
  const name = project?.name ?? path.split("/").pop()!
  const start = useNewThread()
  const every = useTicketList("")
  const [params, setParams] = useSearchParams()
  const tab = params.get("ticket") ? "todo" : params.get("tab") ?? "chats"
  // A thread's own copy of a repo is not a project; show the one its ticket belongs to.
  const owner = isCopy(path) && every.data?.find((t) => t.copy === path)?.project
  if (owner) return <Navigate replace to={projectPath(owner)} />
  const chats = inOrder(project?.chats ?? []).filter((c) => !isCopy(c.cwd))

  return (
    <>
      <PageHeader title={name} />
      <Tabs value={tab} onValueChange={(next) => setParams(next === "chats" ? {} : { tab: String(next) }, { replace: true })} className="items-center">
        <TabsList>{TABS.map(([value, label]) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}</TabsList>
      </Tabs>
      <div className="flex-1 overflow-y-auto px-6 scrollbar-thin">
          <div className={cn("mx-auto flex w-full flex-col gap-8 pt-8 pb-12", tab === "todo" ? "max-w-6xl" : tab === "automations" ? "max-w-3xl" : "max-w-2xl")}>
            {tab === "chats" && (
              <>
                <Composer placeholder={`Start a chat in ${name}`} folder={path} onSend={(m) => start(path, m)} />
                <Section title="Chats">
                  {projects.isPending ? <Skeleton className="h-24" /> : projects.isError ? (
                    <p className="text-sm text-destructive">Gyoza could not read your chats.</p>
                  ) : chats.length ? <ThreadList chats={chats} /> : (
                    <Empty className="border">
                      <EmptyHeader><EmptyTitle>No chats yet</EmptyTitle><EmptyDescription>Type above to start one.</EmptyDescription></EmptyHeader>
                    </Empty>
                  )}
                  {!(older && full.data) && (
                    <Button variant="ghost" size="sm" className="self-center text-muted-foreground" disabled={older && full.isFetching}
                      onClick={() => (older ? full.refetch() : setOlder(true))}>
                      {older && full.isFetching ? "Loading…" : older && full.isError ? "Could not load them. Try again" : "Show older than 60 days"}
                    </Button>
                  )}
                </Section>
              </>
            )}
            {tab === "todo" && (
              <>
                <Tickets key={path} folder={path} />
                <Running folder={path} />
                <CopySetup key={`setup:${path}`} folder={path} />
                <AgentSetup key={`agents:${path}`} folder={path} />
              </>
            )}
            {tab === "automations" && <Automations key={`automations:${path}`} folder={path} />}
            {tab === "scheduled" && <Scheduled />}
          </div>
        </div>
    </>
  )
}
