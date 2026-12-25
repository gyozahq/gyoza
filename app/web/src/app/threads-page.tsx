import { useQuery } from "@tanstack/react-query"
import { ChevronDownIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { threadPath, useProjects } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Page, Rows, Section } from "@/app/page"
import { inOrder, ThreadList } from "@/app/thread-list"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ago, chatTitle, gyoza, type Chat } from "@/lib/gyoza"

type View = "mine" | "shared" | "archived"
const AGENTS = { "": "All agents", claude: "Claude Code", codex: "Codex" }

/** The heading a thread sits under: the day it was last used. */
function day(seconds: number) {
  const date = new Date(seconds * 1000)
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 864e5)
  if (days <= 0) return "Today"
  if (days === 1) return "Yesterday"
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric"
  return date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year })
}

function byDay(chats: Chat[]) {
  const groups = new Map<string, Chat[]>()
  for (const c of chats) {
    const name = c.pinned && !c.archived ? "Pinned" : day(c.time)
    groups.set(name, [...(groups.get(name) ?? []), c])
  }
  return [...groups]
}

function Filter({ value, options, onChange }: { value: string; options: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
        {options[value]} <ChevronDownIcon className="opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {Object.entries(options).map(([key, name]) => <DropdownMenuRadioItem closeOnClick key={key} value={key}>{name}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Nothing({ title, about }: { title: string; about: string }) {
  return <Empty className="border"><EmptyHeader><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{about}</EmptyDescription></EmptyHeader></Empty>
}

const Loading = () => <div className="flex flex-col gap-2">{[0, 1, 2, 3].map((n) => <Skeleton key={n} className="h-11" />)}</div>

function Shared() {
  const shared = useQuery({ queryKey: ["shared"], queryFn: gyoza.shared, retry: false })
  if (shared.isPending) return <Loading />
  if (shared.isError) return <Nothing title="Sharing is not set up on this Mac" about="Set up your workspace in Settings first." />
  if (!shared.data.length) return <Nothing title="Nothing is shared yet" about="Open a thread and share it from there." />
  return (
    <Rows>
      {shared.data.map((c) => (
        <Item key={c.id} size="sm" className="rounded-none" render={<Link to={threadPath(c)} />}>
          <ItemMedia variant="icon"><ToolLogo tool={c.tool} /></ItemMedia>
          <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(c.title)}</ItemTitle></ItemContent>
          <ItemActions className="text-xs text-muted-foreground">{c.by} {ago(c.at)}</ItemActions>
        </Item>
      ))}
    </Rows>
  )
}

export function ThreadsPage() {
  const [view, setView] = useState<View>("mine")
  const [project, setProject] = useState("")
  const [agent, setAgent] = useState("")
  const [older, setOlder] = useState(false)
  const all = older || view === "archived" // the archive always lists every date

  const recent = useProjects()
  const full = useQuery({ queryKey: ["projects", "older"], queryFn: gyoza.allProjects, enabled: all })
  const projects = (all ? full.data : undefined) ?? recent.data
  const loading = view === "archived" ? full.isPending : recent.isPending
  const failed = view === "archived" ? full.isError : recent.isError

  const names = new Map((projects ?? []).flatMap((p) => p.chats.map((c) => [c.id, p.name] as const)))
  const chats = (projects ?? [])
    .filter((p) => !project || p.path === project)
    .flatMap((p) => p.chats)
    .filter((c) => !agent || c.tool === agent)
  const shown = view === "archived" ? chats.filter((c) => c.archived).sort((a, b) => b.time - a.time) : inOrder(chats)

  return (
    <Page title="Threads" about="Only you see a thread until you share it.">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={view} onValueChange={(v) => setView(v as View)}>
          <TabsList>
            <TabsTrigger value="mine">Mine</TabsTrigger>
            <TabsTrigger value="shared">Shared with the workspace</TabsTrigger>
            <TabsTrigger value="archived">Archived</TabsTrigger>
          </TabsList>
        </Tabs>
        {view !== "shared" && (
          <div className="flex gap-2">
            <Filter value={project} onChange={setProject}
              options={{ "": "All projects", ...Object.fromEntries((projects ?? []).map((p) => [p.path, p.name])) }} />
            <Filter value={agent} onChange={setAgent} options={projects?.some((p) => p.chats.some((c) => c.tool === "grok")) ? { ...AGENTS, grok: "Grok Build" } : AGENTS} />
          </div>
        )}
      </div>

      {view === "shared" ? <Shared /> : loading ? <Loading /> : (
        <>
          {failed && <p className="text-sm text-destructive">Gyoza could not read your threads. It will try again.</p>}
          {byDay(shown).map(([name, group]) => (
            <Section key={name} title={name}><ThreadList chats={group} projects={project ? undefined : names} /></Section>
          ))}
          {!shown.length && !failed && (
            view === "archived" ? <Nothing title="Nothing is archived" about="Archive a thread from its menu to move it here." />
              : project || agent ? <Nothing title="No threads match" about="Try another project or agent." />
                : <Nothing title="No threads yet" about="Start one from Home." />
          )}
          {view === "mine" && !(older && full.data) && (
            <Button variant="ghost" size="sm" className="self-center text-muted-foreground" disabled={older && full.isFetching}
              onClick={() => (older ? full.refetch() : setOlder(true))}>
              {older && full.isFetching ? "Loading…" : older && full.isError ? "Could not load them. Try again" : "Show older than 60 days"}
            </Button>
          )}
        </>
      )}
    </Page>
  )
}
