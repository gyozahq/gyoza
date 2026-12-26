import { useMutation, useQuery } from "@tanstack/react-query"
import { BookOpenIcon, BrainIcon, ChevronRightIcon, FolderIcon, HouseIcon, MoonIcon, PlusIcon, SearchIcon, SettingsIcon, SproutIcon, SunIcon } from "lucide-react"
import { useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { DragLink } from "@/app/dock"
import { AddProject } from "@/app/add-project"
import { needClass, needOf, needWords, useNeeds, type Need } from "@/app/attention"
import { projectPath, recent, threadPath, useProjects } from "@/app/data"
import { countWaiting, useNotNow, useWaiting } from "@/app/knowledge/data"
import { Mark, ToolLogo } from "@/app/marks"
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
import { ago, chatTitle, gyoza, isLive, type Chat, type Project } from "@/lib/gyoza"
import { arranged, panes } from "@/lib/layout"
import { cn } from "@/lib/utils"

const PAGES = [["/", "Home", HouseIcon], ["/knowledge", "Knowledge", BookOpenIcon], ["/memory", "Memory", BrainIcon], ["/learning", "Learning", SproutIcon]] as const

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

/** A project and, unfolded, its threads: the ones that need you, pinned ones, then the newest. */
function ProjectItem({ project, at, openChat, chats, needs }: {
  project: Project; at: string; openChat: string; chats: Chat[]; needs: Record<string, Need>
}) {
  const here = at === `/project/${project.path}`
  const inside = project.chats.some((c) => c.id === openChat)
  const [picked, setPicked] = useState(() => localStorage.getItem(`open:${project.path}`))
  const wants = project.chats.some((c) => needs[c.id] === "waiting" || needs[c.id] === "failed")
  const open = picked ? picked === "1" : here || inside || wants
  const fold = () => { localStorage.setItem(`open:${project.path}`, open ? "0" : "1"); setPicked(open ? "0" : "1") }
  const all = inOrder(project.chats)
  const first = all.filter((c) => needs[c.id] === "waiting" || needs[c.id] === "failed" || c.pinned || c.id === openChat)
  const listed = [...first, ...all.filter((c) => !first.includes(c)).slice(0, Math.max(0, 5 - first.length))]
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={here} className="pr-8" render={<Link to={projectPath(project.path)} />}>
        <FolderIcon className="text-muted-foreground" />
        <span>{project.name}</span>
      </SidebarMenuButton>
      {!!all.length && (
        <SidebarMenuAction onClick={fold} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} threads in ${project.name}`}>
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
        </SidebarMenuAction>
      )}
      {open && !!listed.length && (
        <SidebarMenuSub className="mr-0 pr-0">
          {listed.map((c) => {
            const need = needOf(c, openChat)
            return (
              <SidebarMenuSubItem key={c.id} className="group/thread flex items-center">
                <SidebarMenuSubButton className="min-w-0 flex-1" isActive={c.id === openChat} render={<DragLink to={threadPath(c)} />}>
                  {isLive(c) ? <Spinner /> : <ToolLogo tool={c.tool} />}
                  <span className="truncate">{chatTitle(c.title)}</span>
                  <span className={cn("ml-auto shrink-0 text-xs", need ? needClass(need) : "text-muted-foreground")}>{need ? needWords(need) : ago(c.time)}</span>
                </SidebarMenuSubButton>
                <ThreadMenu chat={c} trigger={<button type="button" className="shrink-0 px-1 text-muted-foreground opacity-0 group-hover/thread:opacity-100 focus-visible:opacity-100" aria-label="Thread actions">⋯</button>} />
              </SidebarMenuSubItem>
            )
          })}
        </SidebarMenuSub>
      )}
      <Panes project={project.path} chats={chats} />
    </SidebarMenuItem>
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

  const needs = useNeeds()
  const chats = recent(projects.data)
  const openChat = at.startsWith("/thread/") ? at.slice("/thread/".length) : ""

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
              <SidebarMenuButton onClick={() => setSearching(true)}>
                <SearchIcon /> Search <Kbd className="ml-auto bg-transparent">{format(searchKeys)}</Kbd>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <Group name="Projects" to="/threads" action={
          <SidebarGroupAction className="top-2.5" onClick={() => setAdding(true)} aria-label="Add a project"><PlusIcon /></SidebarGroupAction>
        }>
          {projects.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {projects.isError && <p className="px-2 text-xs text-destructive">Could not read your projects.</p>}
          {projects.data?.length === 0 && <p className="px-2 text-xs text-muted-foreground">Add a folder with the plus.</p>}
          {projects.data?.map((p) => <ProjectItem key={p.path} project={p} at={at} openChat={openChat} chats={chats} needs={needs} />)}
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
