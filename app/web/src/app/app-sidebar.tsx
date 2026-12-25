import { useMutation, useQuery } from "@tanstack/react-query"
import { BookOpenIcon, BotIcon, ChevronRightIcon, FolderIcon, HouseIcon, MessagesSquareIcon, MoonIcon, PlusIcon, SearchIcon, SettingsIcon, SunIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { AddProject } from "@/app/add-project"
import { needClass, needOf, needWords, useNeeds } from "@/app/attention"
import { agentState, projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { AgentMark, Mark, ToolLogo } from "@/app/marks"
import { Search } from "@/app/search"
import { inOrder, ThreadMenu } from "@/app/thread-list"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Kbd } from "@/components/ui/kbd"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu,
  SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton,
} from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { ago, chatTitle, gyoza, isLive } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const PAGES = [["/", "Home", HouseIcon], ["/threads", "Threads", MessagesSquareIcon], ["/knowledge", "Knowledge", BookOpenIcon], ["/agents", "Agents", BotIcon]] as const

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark")
  localStorage.setItem("theme", dark ? "dark" : "light")
}

/** A sidebar group that folds, and stays folded after a restart. */
function Group({ name, action, children }: { name: string; action?: React.ReactNode; children: React.ReactNode }) {
  const key = `folded:${name}`
  const [open, setOpen] = useState(() => !localStorage.getItem(key))
  const fold = (next: boolean) => {
    if (next) localStorage.removeItem(key)
    else localStorage.setItem(key, "1")
    setOpen(next)
  }
  return (
    <Collapsible open={open} onOpenChange={fold}>
      <SidebarGroup className="py-1">
        <SidebarGroupLabel render={<CollapsibleTrigger className="group/fold gap-1 hover:text-sidebar-foreground" />}>
          {name} <ChevronRightIcon className="size-3! group-data-panel-open/fold:rotate-90" />
        </SidebarGroupLabel>
        {action}
        <CollapsibleContent>
          <SidebarGroupContent><SidebarMenu>{children}</SidebarMenu></SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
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
  const agents = useAgents()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const at = decodeURIComponent(pathname)
  const [searching, setSearching] = useState(false)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    const keys: Record<string, () => void> = {
      k: () => setSearching(true), n: () => navigate("/"), ",": () => navigate("/settings"), "[": () => navigate(-1), "]": () => navigate(1),
    }
    const press = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !keys[e.key]) return
      e.preventDefault()
      keys[e.key]()
    }
    addEventListener("keydown", press)
    return () => removeEventListener("keydown", press)
  }, [navigate])

  // Every pinned thread, then the newest few.
  const chats = inOrder(recent(projects.data))
  const needs = useNeeds()
  const marked = chats.filter((c) => needs[c.id])
  const listed = [...marked, ...chats.filter((c) => c.pinned && !needs[c.id]), ...chats.filter((c) => !c.pinned && !needs[c.id]).slice(0, 6)]

  return (
    <Sidebar>
      <SidebarHeader className="gap-2 px-3 pt-10">
        <Link to="/" className="mb-1 flex items-center gap-2 px-1 text-base font-semibold tracking-tight">
          <Mark className="text-foreground dark:text-live" />
          gyoza
        </Link>
        <Button variant="outline" className="justify-start bg-card" onClick={() => navigate("/")}>
          <PlusIcon /> New thread
        </Button>
        <Button variant="ghost" className="justify-start text-muted-foreground" onClick={() => setSearching(true)}>
          <SearchIcon /> Search <Kbd className="ml-auto">⌘K</Kbd>
        </Button>
      </SidebarHeader>
      <SidebarContent className="gap-0 scrollbar-thin">
        <SidebarGroup className="py-1">
          <SidebarMenu>
            {PAGES.map(([to, name, Icon]) => (
              <SidebarMenuItem key={to}>
                <SidebarMenuButton isActive={at === to} render={<Link to={to} />}>
                  <Icon /> {name}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>

        <Group name="Agents">
          {agents.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {agents.isError && <p className="px-2 text-xs text-destructive">Could not read your agents.</p>}
          {agents.data?.length === 0 && <p className="px-2 text-xs text-muted-foreground">Make one on the Agents page.</p>}
          {agents.data?.map((a) => {
            const state = agentState(a)
            return (
              <SidebarMenuItem key={a.name}>
                <SidebarMenuButton isActive={at === `/agent/${a.name}`} render={<Link to={`/agent/${encodeURIComponent(a.name)}`} />} className="h-auto gap-2.5 py-1.5" title={a.error || state.text}>
                  <AgentMark className="w-6! h-auto!" name={a.name} busy={state.tone === "busy"} off={state.tone === "wait" || a.paused} />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate font-medium">{a.name}</span>
                    <span className={cn("truncate text-xs text-muted-foreground", state.tone === "wait" && "text-wait")}>{state.text}</span>
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )
          })}
        </Group>

        <Group name="Recent threads">
          {projects.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
          {projects.data && !listed.length && <p className="px-2 text-xs text-muted-foreground">Start one from Home.</p>}
          {listed.map((c) => {
            const need = needOf(c, at.startsWith("/thread/") ? decodeURIComponent(at.slice("/thread/".length)) : "")
            return (
            <SidebarMenuItem key={c.id}>
              <SidebarMenuButton isActive={at === `/thread/${c.id}`} className="pr-10" render={<Link to={threadPath(c)} />}>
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
        </Group>

        <Group name="Projects" action={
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
            </SidebarMenuItem>
          ))}
        </Group>
      </SidebarContent>
      <SidebarFooter>
        <Update />
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={() => navigate("/settings")}>
            <SettingsIcon /> Settings
          </Button>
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
