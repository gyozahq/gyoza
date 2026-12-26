import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, Navigate, useParams } from "react-router"

import { AgentSetup } from "@/app/agent-setup"
import { Composer } from "@/app/composer"
import { agentState, projectPath, useAgents, useProjects, useNewThread } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { Section } from "@/app/page"
import { PageHeader } from "@/app/page-header"
import { inOrder, ThreadList } from "@/app/thread-list"
import { useTicketList } from "@/app/tickets/ticket"
import { Tickets } from "@/app/tickets/tickets"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { gyoza, isCopy } from "@/lib/gyoza"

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

/** The agent that works this project's tickets, with its controls. */
function Lead({ folder, name }: { folder: string; name: string }) {
  const queries = useQueryClient()
  const agents = useAgents()
  const lead = agents.data?.find((a) => a.project === folder)
  const [say, setSay] = useState("")
  const act = useMutation({
    mutationFn: (what: () => Promise<unknown>) => what(),
    onSettled: () => Promise.all([queries.invalidateQueries({ queryKey: ["agents"] }), queries.invalidateQueries({ queryKey: ["tickets"] })]),
  })
  const failed = act.isError && <p className="text-sm text-destructive">That did not work. Try again.</p>
  if (agents.isPending) return <Skeleton className="h-16" />
  if (agents.isError) return <p className="text-sm text-destructive">Gyoza could not read your agents.</p>

  if (!lead) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 34).replace(/^-+|-+$/g, "") || "project"
    return (
      <Section title="Lead">
        <Item variant="outline" className="bg-card">
          <ItemContent><ItemDescription>An agent that starts this project's tickets, reviews finished ones and merges what passes.</ItemDescription></ItemContent>
          <ItemActions>
            <Button variant="outline" size="sm" disabled={act.isPending} onClick={() => act.mutate(() => gyoza.addLead(`${slug}-lead`, folder))}>Add a lead</Button>
          </ItemActions>
        </Item>
        {failed}
      </Section>
    )
  }

  const busy = !!lead.doing || act.isPending
  const last = lead.log?.findLast((r) => r.kind === "lead")
  return (
    <Section title="Lead" action={
      <div className="flex gap-2">
        <Button variant="ghost" size="sm" onClick={() => act.mutate(() => gyoza.agentPause(lead.name, !lead.paused))}>{lead.paused ? "Resume" : "Pause"}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => act.mutate(() => gyoza.agentTurn(lead.name))}>Run a turn</Button>
      </div>
    }>
      <Item variant="outline" className="bg-card" render={<Link to={`/agent/${encodeURIComponent(lead.name)}`} />}>
        <ItemMedia><AgentMark name={lead.name} busy={busy} className="w-8" /></ItemMedia>
        <ItemContent>
          <ItemTitle>{lead.name}</ItemTitle>
          <ItemDescription>{agentState(lead).text}</ItemDescription>
          {last?.note && <ItemDescription>{last.note}</ItemDescription>}
        </ItemContent>
      </Item>
      <form className="flex gap-2" onSubmit={(e) => {
        e.preventDefault()
        const message = say.trim()
        if (!message || act.isPending) return
        setSay("")
        act.mutate(() => gyoza.agentSay(lead.name, message))
      }}>
        <Input aria-label="Message the lead" placeholder="Say something to the lead" className="bg-card" value={say} onChange={(e) => setSay(e.target.value)} />
        <Button type="submit" variant="outline" disabled={!say.trim() || act.isPending}>Send</Button>
      </form>
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <Switch checked={!!lead.push} onCheckedChange={(push) => act.mutate(() => gyoza.agentPush(lead.name, push))} />
        Push after merging
      </label>
      {failed}
    </Section>
  )
}

export function ProjectPage() {
  const path = decodeURIComponent(useParams().path!)
  const projects = useProjects()
  const project = projects.data?.find((p) => p.path === path)
  const name = project?.name ?? path.split("/").pop()!
  const start = useNewThread()
  const every = useTicketList("")
  // A thread's own copy of a repo is not a project; show the one its ticket belongs to.
  const owner = isCopy(path) && every.data?.find((t) => t.copy === path)?.project
  if (owner) return <Navigate replace to={projectPath(owner)} />
  const chats = inOrder(project?.chats ?? [])

  return (
    <>
      <PageHeader title={name} />
      <div className="flex-1 overflow-y-auto px-6 scrollbar-thin">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 pt-8 pb-12">
          <div className="flex flex-col gap-2">
            <Composer placeholder={`Ask about ${name}, or describe what you want done`} folder={path} onSend={(m) => start(path, m)}>
            </Composer>
            {project && (
              <p className="px-1 text-xs text-muted-foreground">
                {project.synced ? "This folder gets what Gyoza knows about you." : "Gyoza adds what it knows about you when the first message starts."}
              </p>
            )}
          </div>
          <Tickets key={path} folder={path} />
          <CopySetup key={`setup:${path}`} folder={path} />
          <AgentSetup key={`agents:${path}`} folder={path} />
          <Lead key={`lead:${path}`} folder={path} name={name} />
          <Section title="Threads">
            {projects.isPending ? <Skeleton className="h-24" /> : projects.isError ? (
              <p className="text-sm text-destructive">Gyoza could not read your threads.</p>
            ) : chats.length ? <ThreadList chats={chats} /> : (
              <Empty className="border">
                <EmptyHeader><EmptyTitle>No threads yet</EmptyTitle><EmptyDescription>Ask something above to start one.</EmptyDescription></EmptyHeader>
              </Empty>
            )}
          </Section>
        </div>
      </div>
    </>
  )
}
