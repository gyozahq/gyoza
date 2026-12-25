import { AgentPage } from "@/app/agent-page"
import { AgentsPage } from "@/app/agents-page"
import { HomePage } from "@/app/home-page"
import { KnowledgePage } from "@/app/knowledge-page"
import { LearningPage } from "@/app/learning-page"
import { MemoryPage } from "@/app/memory-page"
import { ProjectPage } from "@/app/project-page"
import { SettingsPage } from "@/app/settings-page"
import { ThreadsPage } from "@/app/threads-page"

/** A page pane: Home, a project, settings, and the other screens. */
export function PanePage({ path }: { path: string }) {
  if (path.startsWith("/project/")) return <ProjectPage folder={decodeURIComponent(path.slice(9))} inPane />
  if (path.startsWith("/agent/")) return <AgentPage agentName={decodeURIComponent(path.slice(7))} />
  if (path === "/threads") return <ThreadsPage />
  if (path === "/knowledge") return <KnowledgePage />
  if (path === "/memory") return <MemoryPage />
  if (path === "/learning") return <LearningPage />
  if (path === "/agents") return <AgentsPage />
  if (path === "/settings" || path.startsWith("/settings/")) return <SettingsPage section={path.slice(10) || undefined} />
  return <HomePage />
}

export function pageTitle(path: string, projectName?: string) {
  if (path.startsWith("/thread/")) return ""
  if (path.startsWith("/project/")) return projectName || decodeURIComponent(path.slice(9)).split("/").pop() || "Project"
  if (path.startsWith("/agent/")) return decodeURIComponent(path.slice(7))
  if (path === "/threads") return "Threads"
  if (path === "/knowledge") return "Knowledge"
  if (path === "/memory") return "Memory"
  if (path === "/learning") return "Learning"
  if (path === "/agents") return "Agents"
  if (path === "/settings" || path.startsWith("/settings/")) return "Settings"
  return "Home"
}
