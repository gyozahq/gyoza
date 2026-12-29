import { useMutation, useQuery } from "@tanstack/react-query"
import { ChevronRightIcon, EyeIcon, EyeOffIcon, MoonIcon, PlusIcon, SettingsIcon, SunIcon, UsersIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { AddProject } from "@/app/add-project"
import { needClass, needOf, needWords } from "@/app/attention"
import { agentState, isLoose, projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { countWaiting, teamName, useNotNow, useWaiting } from "@/app/knowledge/data"
import { NewTeam } from "@/app/knowledge/levels"
import { usePlaces } from "@/app/knowledge/levels-data"
import { AgentMark, Mark, ToolLogo } from "@/app/marks"
import { useShown } from "@/app/more-data"
import { madeAgents, projectAgents } from "@/lib/agents"
import { useNeeds } from "@/app/needs-data"
import { PaneIcon } from "@/app/pane-label"
import { useConversationTitles } from "@/app/conversation-title"
import { paneName } from "@/app/pane-name"
import { screenPath, useScreen } from "@/app/screen-store"
import { Search } from "@/app/search"
import { format, useChord, useShortcut } from "@/app/shortcuts"
import { cloudLabel } from "@/app/settings/cloud-list"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Kbd } from "@/components/ui/kbd"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu,
  SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import { useSidebar } from "@/components/ui/sidebar-context"
import { ago, chatTitle, gyoza, isCopy, type Chat, type Project } from "@/lib/gyoza"
import { arranged, panes } from "@/lib/layout"
import { ADVANCED, type Surface } from "@/lib/onboarding"
import { toggleTheme } from "@/lib/theme"
import { cn } from "@/lib/utils"

const PAGES = [["/", "New chat"], ["/needs", "Needs you"], ["/pulls", "Pull requests"], ["/threads", "All chats"]] as const
const MEMORY = [["/knowledge", "Knowledge", "knowledge"], ["/memory", "Memory", "knowledge"], ["/learning", "Learning", "learning"]] as const
/** Where each advanced page opens from More while it is not turned on. */
const MORE: Record<Surface, string> = { knowledge: "/knowledge", learning: "/learning", team: "/team/org", host: "/settings/devices", vault: "/settings/vault" }

/** The advanced pages not turned on yet, one click each, and the switches for them. */
function More({ at, off }: { at: string; off: Surface[] }) {
  return (
    <Group name="More" folded grid>
      {ADVANCED.filter(([key]) => off.includes(key)).map(([key, name]) => (
        <SidebarMenuItem key={key}>
          <SidebarMenuButton isActive={at === MORE[key]} className="text-muted-foreground" render={<Link to={MORE[key]} />}>{name}</SidebarMenuButton>
        </SidebarMenuItem>
      ))}
      <SidebarMenuItem>
        <SidebarMenuButton isActive={at === "/start"} className="text-muted-foreground" render={<Link to="/start" />}>Get started</SidebarMenuButton>
      </SidebarMenuItem>
    </Group>
  )
}

/** A sidebar group that folds, and stays folded after a restart. */
function Group({ name, to, action, folded, grid, children }: { name: string; to?: string; folded?: boolean; grid?: boolean; action?: React.ReactNode; children: React.ReactNode }) {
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
            className={cn("group/fold rounded p-0.5 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/label:opacity-100", open && "opacity-0", "max-md:p-2 max-md:opacity-100 pointer-coarse:opacity-100")}>
            <ChevronRightIcon className="size-3 group-data-panel-open/fold:rotate-90" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        {action}
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu className={grid ? "max-md:grid max-md:grid-cols-2 max-md:gap-x-1" : undefined}>{children}</SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  )
}

/** The panes of a project's screen, once it holds more than one plain page. */
function Panes({ project, chats }: { project: string; chats: Chat[] }) {
  useConversationTitles()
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

/** A project that opens to its latest chats, each with the logo of the agent in it. */
function ProjectItem({ project, at, chats, first, hidden, onHide }: { project: Project; at: string; chats: Chat[]; first: boolean; hidden: boolean; onHide: () => void }) {
  const agents = projectAgents(madeAgents(useAgents().data ?? []).inProjects, project.path)
  const key = `open:${project.path}`
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (first ? "1" : "0")) === "1")
  const toggle = () => {
    localStorage.setItem(key, open ? "0" : "1")
    setOpen(!open)
  }
  const own = project.chats.filter((c) => !c.archived && !isCopy(c.cwd))
  const needs = own.map((c) => needOf(c, ""))
  const need = (["waiting", "failed"] as const).find((n) => needs.includes(n))
  const inside = !!own.length || !!agents.length
  const count = [own.length && `${own.length} ${own.length === 1 ? "chat" : "chats"}`, agents.length && `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`].filter(Boolean)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={at === `/project/${project.path}`} className="h-auto py-1.5 pr-14 max-md:pr-20" render={<Link to={projectPath(project.path)} />}>
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{project.name}</span>
          <span className={cn("text-xs text-muted-foreground", need && needClass(need))}>
            {need ? needWords(need) : count.length ? [...count, ...(own.length ? [ago(project.time)] : [])].join(" · ") : "No chats yet"}
          </span>
        </span>
      </SidebarMenuButton>
      {inside && (
        <button type="button" onClick={toggle} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${agents.length ? "agents and chats" : "chats"} in ${project.name}`}
          className="absolute top-3.5 right-2 rounded p-1 text-muted-foreground hover:text-sidebar-foreground max-md:top-1 max-md:right-0 max-md:flex max-md:size-10 max-md:items-center max-md:justify-center">
          <ChevronRightIcon className={cn("size-3.5", open && "rotate-90")} />
        </button>
      )}
      {open && inside && (
        <SidebarMenuSub className="mx-0 border-0 px-0">
          {agents.map((a) => (
            <SidebarMenuSubItem key={a.name}>
              <SidebarMenuSubButton isActive={at === `/agent/${a.name}`} render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />}>
                <AgentMark name={a.name} busy={!!a.doing} off={a.paused || agentState(a).tone === "wait"} className="w-4 shrink-0" />
                <span>{a.name}</span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
          {recent([{ ...project, chats: own }]).slice(0, 5).map((c) => (
            <SidebarMenuSubItem key={c.id}>
              <SidebarMenuSubButton isActive={at === `/thread/${c.id}`} render={<Link to={threadPath(c)} />}>
                <span className="shrink-0"><ToolLogo tool={c.tool} /></span>
                <span>{chatTitle(c.title)}</span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      )}
      <button type="button" onClick={onHide} aria-label={`${hidden ? "Keep" : "Hide"} ${project.name} in the sidebar`} title={hidden ? "Keep in the sidebar" : "Hide from the sidebar"}
        className="absolute top-3.5 right-8 rounded p-1 text-muted-foreground opacity-0 group-hover/menu-item:opacity-100 hover:text-sidebar-foreground focus-visible:opacity-100 max-md:top-1 max-md:right-10 max-md:flex max-md:size-10 max-md:items-center max-md:justify-center max-md:opacity-100 pointer-coarse:opacity-100">
        {hidden ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}
      </button>
      <Panes project={project.path} chats={chats} />
    </SidebarMenuItem>
  )
}

const FEW = 5

/** The projects used last, then the rest and the hidden ones behind one button. */
function Projects({ projects, at, chats }: { projects: Project[]; at: string; chats: Chat[] }) {
  const [hidden, setHidden] = useState<string[]>(() => JSON.parse(localStorage.getItem("projects:hidden") ?? "[]"))
  const [all, setAll] = useState(false)
  const flip = (path: string) => {
    const next = hidden.includes(path) ? hidden.filter((p) => p !== path) : [...hidden, path]
    localStorage.setItem("projects:hidden", JSON.stringify(next))
    setHidden(next)
  }
  const few = projects.filter((p) => !hidden.includes(p.path)).slice(0, FEW)
  const shown = all ? projects : projects.filter((p) => few.includes(p) || at === `/project/${p.path}`)
  return (
    <>
      {shown.map((p) => <ProjectItem key={p.path} first={p === few[0]} project={p} at={at} chats={chats} hidden={hidden.includes(p.path)} onHide={() => flip(p.path)} />)}
      {projects.length > few.length && (
        <Button variant="ghost" size="xs" className="self-start text-muted-foreground" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${projects.length}`}</Button>
      )}
    </>
  )
}

/** The organization and the person's teams in it. */
function Organization({ at }: { at: string }) {
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 })
  const places = usePlaces().data
  const [naming, setNaming] = useState(false)
  return (
    <Group name="Team" action={places?.person && (
      <SidebarGroupAction className="top-2.5" onClick={() => setNaming(true)} aria-label="New team"><PlusIcon /></SidebarGroupAction>
    )}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={at === "/team/org"} render={<Link to="/team/org" />}>
          <span>{workspace.data?.name ?? "Organization"}</span>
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

/** The agents that keep at a job on a schedule. A project's agents are shown with their project instead. */
function Agents({ at }: { at: string }) {
  const all = useAgents().data
  const cloud = useQuery({ queryKey: ["team"], queryFn: gyoza.team, retry: false }).data?.filter((m) => m.where === "cloud") ?? []
  if (!all) return null
  const { own: agents, inProjects } = madeAgents(all)
  return (
    <Group name="Agents" to="/agents">
      {!agents.length && !inProjects.length && !cloud.length && <SidebarMenuItem><SidebarMenuButton className="text-muted-foreground" render={<Link to="/agents" />}>Start one</SidebarMenuButton></SidebarMenuItem>}
      {agents.map((a) => {
        const { text, tone } = agentState(a)
        return (
          <SidebarMenuItem key={a.name}>
            <SidebarMenuButton isActive={at === `/agent/${a.name}`} className="h-auto gap-3 py-2" render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />}>
              <AgentMark name={a.name} busy={tone === "busy"} off={a.paused || tone === "wait"} className="h-auto! w-14!" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{a.name}</span>
                <span className={cn("truncate text-xs text-muted-foreground", tone === "wait" && "text-wait")}>{text}</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )
      })}
      {cloud.map((m) => (
        <SidebarMenuItem key={m.name}>
          <SidebarMenuButton isActive={at === `/personal/${m.name}`} className="h-auto py-2" render={<Link to={`/personal/${m.name}`} />}>
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{cloudLabel(m.name)}</span>
              <span className="truncate text-xs text-muted-foreground">{m.wakes ? "Personal agent" : m.seen ? "Reads messages when it checks" : "Not connected yet"}</span>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
      {!!inProjects.length && <SidebarMenuItem><SidebarMenuButton className="text-muted-foreground" render={<Link to="/agents" />}>{inProjects.length} in projects</SidebarMenuButton></SidebarMenuItem>}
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
  const { pathname, key } = useLocation()
  const { setOpenMobile } = useSidebar()
  // On a phone the sidebar covers the page, so picking something puts it away.
  useEffect(() => setOpenMobile(false), [key, setOpenMobile])
  const navigate = useNavigate()
  const at = decodeURIComponent(pathname)
  const [searching, setSearching] = useState(false)
  const [adding, setAdding] = useState(false)
  const searchKeys = useChord("search")
  useShortcut("search", () => setSearching(true))
  useShortcut("ask", () => navigate("/"))
  const waiting = countWaiting(useWaiting().data, useNotNow())
  const needed = useNeeds().length

  const chats = recent(projects.data)
  const on = useShown()
  const off = ADVANCED.map(([key]) => key).filter((key) => !on.includes(key) && !(key === "learning" && waiting > 0))
  const memory = MEMORY.filter(([to, , key]) => on.includes(key) || (to === "/learning" && waiting > 0))

  return (
    <Sidebar>
      <SidebarHeader className="gap-2 px-3 pt-10 max-md:pt-2">
        <Link to="/" className="mb-1 flex items-center gap-2 px-1 text-base font-semibold tracking-tight max-md:mb-0">
          <Mark className="text-foreground dark:text-live" />
          gyoza
        </Link>
      </SidebarHeader>
      <SidebarContent className="gap-0 scrollbar-thin">
        <SidebarGroup className="py-1">
          <SidebarMenu>
            {PAGES.map(([to, name]) => (
              <SidebarMenuItem key={to}>
                <SidebarMenuButton isActive={at === to} render={<Link to={to} />}>
                  {name}
                </SidebarMenuButton>
                {to === "/needs" && needed > 0 && <SidebarMenuBadge className="text-wait" aria-label={`${needed} need you`}>{needed}</SidebarMenuBadge>}
              </SidebarMenuItem>
            ))}
            <SidebarMenuItem>
              <SidebarMenuButton onClick={() => setSearching(true)}>
                Search <Kbd className="ml-auto bg-transparent">{format(searchKeys)}</Kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <Group name="Projects" action={
          <SidebarGroupAction className="top-2.5" onClick={() => setAdding(true)} aria-label="Add a project"><PlusIcon /></SidebarGroupAction>
        }>
          {projects.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {projects.isError && (
            <div className="flex items-center gap-1 px-2 text-xs text-destructive">
              <span>Could not read your projects.</span>
              <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => void projects.refetch()}>Try again</Button>
            </div>
          )}
          {projects.data?.every((p) => isLoose(p.path)) && <p className="px-2 text-xs text-muted-foreground">Add a folder with the plus.</p>}
          {projects.data && <Projects projects={projects.data.filter((p) => !isLoose(p.path))} at={at} chats={chats} />}
        </Group>
        <Agents at={at} />
        {on.includes("team") && <Organization at={at} />}
        {/* What agents know and learn, kept lower and quieter than what needs steering. */}
        {!!memory.length && <Group name="Memory">
          {memory.map(([to, name]) => (
            <SidebarMenuItem key={to}>
              <SidebarMenuButton isActive={at === to} className="text-muted-foreground" render={<Link to={to} />}>{name}</SidebarMenuButton>
              {to === "/learning" && waiting > 0 && <SidebarMenuBadge className="text-wait" aria-label={`${waiting} waiting for you`}>{waiting}</SidebarMenuBadge>}
            </SidebarMenuItem>
          ))}
        </Group>}
        <More at={at} off={off} />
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
