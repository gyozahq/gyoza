import { useMutation, useQuery } from "@tanstack/react-query"
import { BookOpenIcon, BrainIcon, Building2Icon, ChevronRightIcon, FolderIcon, MoonIcon, PlusIcon, SearchIcon, SettingsIcon, SproutIcon, SquarePenIcon, SunIcon, UsersIcon } from "lucide-react"
import { useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { DragLink } from "@/app/dock"
import { AccessIcon, useAccess } from "@/app/access"
import { AddProject } from "@/app/add-project"
import { needClass, needOf, needWords } from "@/app/attention"
import { agentState, isLoose, projectName, projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { countWaiting, teamName, useNotNow, useWaiting, whereName } from "@/app/knowledge/data"
import { NewTeam, usePlaces } from "@/app/knowledge/levels"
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
  SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { ago, chatTitle, gyoza, isCopy, isLive, type Chat, type Project } from "@/lib/gyoza"
import { arranged, panes } from "@/lib/layout"
import { cn } from "@/lib/utils"

const PAGES = [["/", "New chat", SquarePenIcon], ["/knowledge", "Knowledge", BookOpenIcon], ["/memory", "Memory", BrainIcon], ["/learning", "Learning", SproutIcon]] as const

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark")
  localStorage.setItem("theme", dark ? "dark" : "light")
}

/** A sidebar group that folds, and stays folded after a restart. */
function Group({ name, to, action, folded, children }: { name: string; to?: string; folded?: boolean; action?: React.ReactNode; children: React.ReactNode }) {
  const key = `folded:${name}`
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (folded ? "1" : "0")) !== "1")
  const here = useLocation().pathname === to
  const fold = (next: boolean) => {
    localStorage.setItem(key, next ? "0" : "1")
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

/** One chat, with the project it belongs to. */
function ChatItem({ chat, project, openChat }: { chat: Chat; project: string; openChat: string }) {
  const need = needOf(chat, openChat)
  const access = useAccess()(chat.id)
  return (
    <SidebarMenuItem className="group/thread">
      <SidebarMenuButton isActive={chat.id === openChat} className="h-auto py-1.5 pr-8" render={<DragLink to={threadPath(chat)} />}>
        {isLive(chat) ? <Spinner /> : <ToolLogo tool={chat.tool} />}
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{chatTitle(chat.title)}</span>
          <span className={cn("flex items-center gap-1 text-xs", need ? needClass(need) : "text-muted-foreground")}>
            {access && <span title={`Shared with ${whereName(access)}`} className="flex shrink-0 items-center gap-1"><AccessIcon to={access} className="size-3!" />{whereName(access)} ·</span>}
            <span className="truncate">{need ? needWords(need) : access ? projectName(project) : `${projectName(project)} · ${ago(chat.time)}`}</span>
          </span>
        </span>
      </SidebarMenuButton>
      <ThreadMenu chat={chat} trigger={<button type="button" className="absolute top-3 right-2 text-muted-foreground opacity-0 group-hover/thread:opacity-100 focus-visible:opacity-100" aria-label="Chat actions">⋯</button>} />
    </SidebarMenuItem>
  )
}

function ProjectItem({ project, at, chats }: { project: Project; at: string; chats: Chat[] }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={at === `/project/${project.path}`} render={<Link to={projectPath(project.path)} />}>
        <FolderIcon className="text-muted-foreground" />
        <span>{project.name}</span>
      </SidebarMenuButton>
      <Panes project={project.path} chats={chats} />
    </SidebarMenuItem>
  )
}

/** The organization and the person's teams in it. */
function Organization({ at }: { at: string }) {
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 })
  const places = usePlaces().data
  const [naming, setNaming] = useState(false)
  return (
    <Group name="Organization" action={places?.person && (
      <SidebarGroupAction className="top-2.5" onClick={() => setNaming(true)} aria-label="New team"><PlusIcon /></SidebarGroupAction>
    )}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={at === "/team/org"} render={<Link to="/team/org" />}>
          <Building2Icon className="text-muted-foreground" /> <span>{workspace.data?.name ?? "Organization"}</span>
        </SidebarMenuButton>
        {!!places?.teams.length && (
          <SidebarMenuSub>
            {places.teams.map((t) => (
              <SidebarMenuSubItem key={t}>
                <SidebarMenuSubButton isActive={at === `/team/${t}`} render={<Link to={`/team/${t}`} />}><UsersIcon /> <span>{teamName(t)}</span></SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        )}
      </SidebarMenuItem>
      <NewTeam open={naming} onOpenChange={setNaming} />
    </Group>
  )
}

/** The agents that keep at a job on a schedule. A project's lead is shown with its project instead. */
function Agents({ at }: { at: string }) {
  const agents = useAgents().data?.filter((a) => !a.project)
  if (!agents?.length) return null
  return (
    <Group name="Agents" to="/agents">
      {agents.map((a) => {
        const { text, tone } = agentState(a)
        return (
          <SidebarMenuItem key={a.name}>
            <SidebarMenuButton isActive={at === `/agent/${a.name}`} className="h-auto gap-2.5 py-1.5" render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />}>
              <AgentMark name={a.name} busy={tone === "busy"} off={a.paused || tone === "wait"} className="h-auto! w-8!" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{a.name}</span>
                <span className={cn("truncate text-xs text-muted-foreground", tone === "wait" && "text-wait")}>{text}</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )
      })}
    </Group>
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
  const projects = useProjects()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const at = decodeURIComponent(pathname)
  const [searching, setSearching] = useState(false)
  const [adding, setAdding] = useState(false)
  const searchKeys = useChord("search")
  useShortcut("search", () => setSearching(true))
  useShortcut("ask", () => navigate("/"))
  const waiting = countWaiting(useWaiting().data, useNotNow())

  const chats = recent(projects.data)
  const openChat = at.startsWith("/thread/") ? at.slice("/thread/".length) : ""

  // Threads work in their own copy and are shown inside the chat that started them.
  const home = new Map(projects.data?.flatMap((p) => p.chats.map((c) => [c.id, p.path] as const)))
  const mine = inOrder(chats.filter((c) => !isCopy(c.cwd)))
  const first = mine.filter((c) => c.pinned || c.id === openChat || ["waiting", "failed"].includes(needOf(c, openChat) ?? ""))
  const listed = [...first, ...mine.filter((c) => !first.includes(c)).slice(0, Math.max(0, 12 - first.length))]

  return (
    <Sidebar>
      <SidebarHeader className="gap-2 px-3 pt-10">
        <Link to="/" className="mb-2 flex items-center gap-2.5 px-1 text-2xl font-semibold tracking-tight">
          <Mark className="w-11 text-foreground dark:text-live" />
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
              <SidebarMenuButton onClick={() => setSearching(true)}>
                <SearchIcon /> Search <Kbd className="ml-auto bg-transparent">{format(searchKeys)}</Kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <Organization at={at} />
        <Agents at={at} />
        <Group name="Chats" to="/threads">
          {projects.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {listed.map((c) => <ChatItem key={c.id} chat={c} project={home.get(c.id)!} openChat={openChat} />)}
          {mine.length > listed.length && (
            <SidebarMenuItem><SidebarMenuButton className="text-muted-foreground" render={<Link to="/threads" />}>All chats</SidebarMenuButton></SidebarMenuItem>
          )}
        </Group>
        <Group name="Projects" folded action={
          <SidebarGroupAction className="top-2.5" onClick={() => setAdding(true)} aria-label="Add a project"><PlusIcon /></SidebarGroupAction>
        }>
          {projects.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {projects.isError && <p className="px-2 text-xs text-destructive">Could not read your projects.</p>}
          {projects.data?.length === 0 && <p className="px-2 text-xs text-muted-foreground">Add a folder with the plus.</p>}
          {projects.data?.filter((p) => !isLoose(p.path)).map((p) => <ProjectItem key={p.path} project={p} at={at} chats={chats} />)}
        </Group>
      </SidebarContent>
      <SidebarFooter>
        <Update />
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={() => navigate("/settings")}>
            <SettingsIcon /> Settings
          </Button>
          <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={toggleTheme} aria-label="Switch between light and dark">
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
