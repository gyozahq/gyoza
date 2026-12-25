import { useMutation, useQuery } from "@tanstack/react-query"
import { BookOpenIcon, BrainIcon, ChevronRightIcon, FolderIcon, MoonIcon, PlusIcon, SearchIcon, SettingsIcon, SproutIcon, SquarePenIcon, SunIcon } from "lucide-react"
import { useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { ArrowDownIcon, ArrowUpIcon, ListFilterIcon } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DragLink } from "@/app/dock"
import { openAsk } from "@/app/ask-store"
import { AddProject } from "@/app/add-project"
import { needClass, needOf, needWords, useNeeds } from "@/app/attention"
import { agentState, projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { countWaiting, useNotNow, useWaiting } from "@/app/knowledge/data"
import { AgentMark, Mark, ToolLogo } from "@/app/marks"
import { PaneIcon, paneName } from "@/app/pane-label"
import { screenPath, useScreen } from "@/app/screen-store"
import { Search } from "@/app/search"
import { format, useChord, useShortcut } from "@/app/shortcuts"
import { inOrder, ThreadMenu } from "@/app/thread-list"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Kbd } from "@/components/ui/kbd"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu,
  SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { ago, chatTitle, gyoza, isLive, type Chat } from "@/lib/gyoza"
import { arranged, panes } from "@/lib/layout"
import { cn } from "@/lib/utils"

const PAGES = [["/", "New thread", SquarePenIcon], ["/knowledge", "Knowledge", BookOpenIcon], ["/memory", "Memory", BrainIcon], ["/learning", "Learning", SproutIcon]] as const

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark")
  localStorage.setItem("theme", dark ? "dark" : "light")
}

/** A sidebar group that folds, and stays folded after a restart. */
function Group({ name, to, action, children }: { name: string; to?: string; action?: React.ReactNode; children: React.ReactNode }) {
  const key = `folded:${name}`
  const [open, setOpen] = useState(() => !localStorage.getItem(key))
  const here = useLocation().pathname === to
  const fold = (next: boolean) => {
    if (next) localStorage.removeItem(key)
    else localStorage.setItem(key, "1")
    setOpen(next)
  }
  return (
    <Collapsible open={open} onOpenChange={fold}>
      <SidebarGroup className="py-1">
        <SidebarGroupLabel className="group/label gap-1">
          {to ? <Link to={to} className={cn("hover:text-sidebar-foreground", here && "text-sidebar-foreground")}>{name}</Link> : name}
          <CollapsibleTrigger aria-label={`${open ? "Fold" : "Unfold"} ${name}`}
            className={cn("group/fold rounded p-0.5 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/label:opacity-100", open && "opacity-0")}>
            <ChevronRightIcon className="size-3 group-data-panel-open/fold:rotate-90" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        {action}
        <CollapsibleContent>
          <SidebarGroupContent><SidebarMenu>{children}</SidebarMenu></SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  )
}

/** The panes of a project's screen, once it holds more than one plain page. */
function Panes({ project, chats }: { project: string; chats: Chat[] }) {
  const screen = useScreen(project)
  const here = decodeURIComponent(useLocation().pathname) === `/screen/${project}`
  if (!screen || !arranged(screen.tree)) return null
  return (
    <SidebarMenuSub>
      {panes(screen.tree).filter((p) => p.kind !== "empty").map((p) => (
        <SidebarMenuSubItem key={p.id}>
          <SidebarMenuSubButton isActive={here && screen.selected === p.id} render={<Link to={screenPath(project)} state={{ pane: p.id }} />}>
            <PaneIcon pane={p} chats={chats} />
            <span>{paneName(p, chats)}</span>
          </SidebarMenuSubButton>
        </SidebarMenuSubItem>
      ))}
    </SidebarMenuSub>
  )
}

/** Offers a newer app once there is one, and installs it together with the engine. */
function Update() {
  const newer = useQuery({ queryKey: ["update"], queryFn: () => gyoza.appUpdate(false), refetchInterval: 6 * 3600_000, retry: false })
  const update = useMutation({
    mutationFn: async () => {
      await gyoza.updateEngine()
      await gyoza.appUpdate(true)
    },
  })
  if (!newer.data) return null
  return (
    <Button variant="outline" size="sm" disabled={update.isPending} onClick={() => update.mutate()}>
      {update.isPending ? "Updating Gyoza…" : update.isError ? "Update failed. Try again" : `Update to ${newer.data}`}
    </Button>
  )
}

export function AppSidebar() {
  const [editing, edit] = useState(false)
  const [groups, setGroups] = useState<{ name: string; hidden: boolean }[]>(() => {
    const saved = localStorage.getItem("sidebar-groups")
    return saved ? JSON.parse(saved) : ["Threads", "Agents", "Projects"].map((name) => ({ name, hidden: false }))
  })
  const moveGroup = (i: number, by: number) => {
    const next = [...groups]
    if (!by) next[i] = { ...next[i], hidden: !next[i].hidden }
    else next.splice(i + by, 0, ...next.splice(i, 1))
    setGroups(next)
    localStorage.setItem("sidebar-groups", JSON.stringify(next))
  }
  const projects = useProjects()
  const agents = useAgents()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const at = decodeURIComponent(pathname)
  const [searching, setSearching] = useState(false)
  const [adding, setAdding] = useState(false)
  const searchKeys = useChord("search"), askKeys = useChord("ask")
  useShortcut("search", () => setSearching(true))
  const waiting = countWaiting(useWaiting().data, useNotNow())

  // Threads that ask for something and pinned ones always show, then the newest up to eight.
  const chats = inOrder(recent(projects.data))
  const needs = useNeeds()
  const first = chats.filter((c) => needs[c.id] === "waiting" || needs[c.id] === "failed" || c.pinned)
  const listed = [...first, ...chats.filter((c) => !first.includes(c)).slice(0, Math.max(3, 8 - first.length))]

  const sections: Record<string, React.ReactNode> = {
    Threads: <Group key="Threads" name="Threads" to="/threads">
          {projects.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {projects.data && !listed.length && <p className="px-2 text-xs text-muted-foreground">Start one from Home.</p>}
          {listed.map((c) => {
            const need = needOf(c, at.startsWith("/thread/") ? decodeURIComponent(at.slice("/thread/".length)) : "")
            return (
            <SidebarMenuItem key={c.id}>
              <SidebarMenuButton isActive={at === `/thread/${c.id}`} className={need ? "pr-20!" : "pr-10"} render={<DragLink to={threadPath(c)} />}>
                {isLive(c) ? <Spinner /> : <ToolLogo tool={c.tool} />}
                <span>{chatTitle(c.title)}</span>
              </SidebarMenuButton>
              <SidebarMenuBadge className={cn("font-normal group-focus-within/menu-item:opacity-0 group-hover/menu-item:opacity-0 group-has-aria-expanded/menu-item:opacity-0", need ? needClass(need) : "text-muted-foreground")}>
                {need ? needWords(need) : ago(c.time)}
              </SidebarMenuBadge>
              <ThreadMenu chat={c} trigger={<SidebarMenuAction showOnHover />} />
            </SidebarMenuItem>
            )
          })}
        </Group>,
    Agents: <Group key="Agents" name="Agents" to="/agents">
          {agents.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {agents.isError && <p className="px-2 text-xs text-destructive">Could not read your agents.</p>}
          {agents.data?.length === 0 && <p className="px-2 text-xs text-muted-foreground">Make one on the Agents page.</p>}
          {agents.data?.map((a) => {
            const state = agentState(a)
            return (
              <SidebarMenuItem key={a.name}>
                <SidebarMenuButton isActive={at === `/agent/${a.name}`} render={<DragLink to={`/agent/${encodeURIComponent(a.name)}`} />} title={a.error || state.text}>
                  <AgentMark name={a.name} busy={state.tone === "busy"} off={state.tone === "wait" || a.paused} />
                  <span>{a.name}</span>
                </SidebarMenuButton>
                {state.tone === "busy" && <SidebarMenuBadge><Spinner className="text-live" /></SidebarMenuBadge>}
              </SidebarMenuItem>
            )
          })}
        </Group>,
    Projects: <Group key="Projects" name="Projects" action={
          <SidebarGroupAction className="top-2.5" onClick={() => setAdding(true)} aria-label="Add a project"><PlusIcon /></SidebarGroupAction>
        }>
          {projects.isError && <p className="px-2 text-xs text-destructive">Could not read your projects.</p>}
          {projects.data?.length === 0 && <p className="px-2 text-xs text-muted-foreground">Add a folder with the plus.</p>}
          {projects.data?.map((p) => (
            <SidebarMenuItem key={p.path}>
              <SidebarMenuButton isActive={at === `/project/${p.path}`} className="pr-10" render={<Link to={projectPath(p.path)} />}>
                <FolderIcon className="text-muted-foreground" />
                <span>{p.name}</span>
              </SidebarMenuButton>
              <SidebarMenuBadge className="font-normal text-muted-foreground">{inOrder(p.chats).length || ""}</SidebarMenuBadge>
              <Panes project={p.path} chats={chats} />
            </SidebarMenuItem>
          ))}
        </Group>,
  }

  return (
    <Sidebar>
      <SidebarHeader className="gap-2 px-3 pt-10">
        <Link to="/" className="mb-1 flex items-center gap-2 px-1 text-base font-semibold tracking-tight">
          <Mark className="text-foreground dark:text-live" />
          gyoza
        </Link>
      </SidebarHeader>
      <SidebarContent className="gap-0 scrollbar-thin">
        <SidebarGroup className="py-1">
          <SidebarMenu>
            {PAGES.map(([to, name, Icon]) => (
              <SidebarMenuItem key={to}>
                <SidebarMenuButton isActive={at === to} render={<Link to={to} />}>
                  <Icon /> {name}
                </SidebarMenuButton>
                {to === "/learning" && waiting > 0 && <SidebarMenuBadge className="text-wait" aria-label={`${waiting} waiting for you`}>{waiting}</SidebarMenuBadge>}
              </SidebarMenuItem>
            ))}
            <SidebarMenuItem>
              <SidebarMenuButton onClick={openAsk}>
                <Mark className="w-4" /> Ask Gyoza <Kbd className="ml-auto bg-transparent">{format(askKeys)}</Kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton onClick={() => setSearching(true)}>
                <SearchIcon /> Search <Kbd className="ml-auto bg-transparent">{format(searchKeys)}</Kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        {groups.map(({ name, hidden }) => !hidden && sections[name])}
      </SidebarContent>
      <SidebarFooter>
        <Update />
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={() => navigate("/settings")}>
            <SettingsIcon /> Settings
          </Button>
          <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={() => edit(true)} aria-label="Arrange sidebar"><ListFilterIcon /></Button>
          <Dialog open={editing} onOpenChange={edit}>
            <DialogContent className="sm:max-w-sm">
              <DialogHeader><DialogTitle>Arrange sidebar</DialogTitle></DialogHeader>
              {groups.map(({ name, hidden }, i) => (
                <div key={name} className="flex items-center gap-2">
                  <label className="flex flex-1 items-center gap-2 text-sm"><input type="checkbox" checked={!hidden} onChange={() => moveGroup(i, 0)} />{name}</label>
                  <Button variant="ghost" size="icon-sm" aria-label={`Move ${name} up`} disabled={!i} onClick={() => moveGroup(i, -1)}><ArrowUpIcon /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Move ${name} down`} disabled={i === groups.length - 1} onClick={() => moveGroup(i, 1)}><ArrowDownIcon /></Button>
                </div>
              ))}
            </DialogContent>
          </Dialog>
          <Button variant="ghost" size="icon-sm" onClick={toggleTheme} aria-label="Switch between light and dark">
            <SunIcon className="hidden dark:block" />
            <MoonIcon className="dark:hidden" />
          </Button>
        </div>
      </SidebarFooter>
      <Search open={searching} onOpenChange={setSearching} />
      <AddProject open={adding} onOpenChange={setAdding} />
    </Sidebar>
  )
}
