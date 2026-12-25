import { BookOpenIcon, BotIcon, FolderIcon, HouseIcon, MessagesSquareIcon, MoonIcon, PlusIcon, SettingsIcon, SunIcon } from "lucide-react"
import { Link, useLocation, useNavigate } from "react-router"

import { agentState, projectPath, recent, threadPath, useAgents, useProjects } from "@/app/data"
import { AgentMark, Mark, ToolLogo } from "@/app/marks"
import { Button } from "@/components/ui/button"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu,
  SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton,
} from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { ago, isLive } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const PAGES = [["/", "Home", HouseIcon], ["/threads", "Threads", MessagesSquareIcon], ["/knowledge", "Knowledge", BookOpenIcon], ["/agents", "Agents", BotIcon]] as const

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark")
  localStorage.setItem("theme", dark ? "dark" : "light")
}

export function AppSidebar() {
  const projects = useProjects()
  const agents = useAgents()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const at = decodeURIComponent(pathname)

  return (
    <Sidebar>
      <SidebarHeader className="gap-3 px-3 pt-10">
        <Link to="/" className="flex items-center gap-2 px-1 text-base font-semibold tracking-tight">
          <Mark className="text-foreground dark:text-live" />
          gyoza
        </Link>
        <Button variant="outline" className="justify-start bg-card" onClick={() => navigate("/")}>
          <PlusIcon /> New thread
        </Button>
      </SidebarHeader>
      <SidebarContent className="scrollbar-thin">
        <SidebarGroup className="pb-0">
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

        <SidebarGroup className="pb-0">
          <SidebarGroupLabel>Agents</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {agents.isPending && [0, 1, 2].map((n) => <SidebarMenuSkeleton key={n} showIcon />)}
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
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup className="pb-0">
          <SidebarGroupLabel>Recent threads</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {recent(projects.data).slice(0, 6).map((c) => (
                <SidebarMenuItem key={c.id}>
                  <SidebarMenuButton isActive={at === `/thread/${c.id}`} className="pr-10" render={<Link to={threadPath(c)} />}>
                    {isLive(c) ? <Spinner /> : <ToolLogo tool={c.tool} />}
                    <span>{c.title || "Untitled"}</span>
                  </SidebarMenuButton>
                  <SidebarMenuBadge className="font-normal text-muted-foreground">{ago(c.time)}</SidebarMenuBadge>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>Projects</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {projects.data?.map((p) => (
                <SidebarMenuItem key={p.path}>
                  <SidebarMenuButton isActive={at === `/project/${p.path}`} className="pr-10" render={<Link to={projectPath(p.path)} />}>
                    <FolderIcon className="text-muted-foreground" />
                    <span>{p.name}</span>
                  </SidebarMenuButton>
                  <SidebarMenuBadge className="font-normal text-muted-foreground">{p.chats.length || ""}</SidebarMenuBadge>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="flex-row justify-between">
        <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={() => navigate("/settings")}>
          <SettingsIcon /> Settings
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={toggleTheme} aria-label="Switch between light and dark">
          <SunIcon className="hidden dark:block" />
          <MoonIcon className="dark:hidden" />
        </Button>
      </SidebarFooter>
    </Sidebar>
  )
}
