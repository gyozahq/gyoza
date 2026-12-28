import { Route, Routes } from "react-router"

import { AgentPage } from "@/app/agent-page"
import { AgentsPage } from "@/app/agents-page"
import { HomePage } from "@/app/home-page"
import { KnowledgePage } from "@/app/knowledge-page"
import { LearningPage } from "@/app/learning-page"
import { MemoryPage } from "@/app/memory-page"
import { NeedsPage } from "@/app/needs-page"
import { PullsPage } from "@/app/pulls-page"
import { ProjectPage } from "@/app/project-page"
import { SettingsPage } from "@/app/settings-page"
import { PersonalPage } from "@/app/personal-page"
import { SharedPage } from "@/app/shared-page"
import { TeamPage } from "@/app/team-page"
import { ThreadsPage } from "@/app/threads-page"

const ROUTES = [
  ["/", HomePage],
  ["/project/:path", ProjectPage],
  ["/threads", ThreadsPage],
  ["/knowledge", KnowledgePage],
  ["/memory", MemoryPage],
  ["/needs", NeedsPage],
  ["/pulls", PullsPage],
  ["/learning", LearningPage],
  ["/personal/:name", PersonalPage],
  ["/shared/:id", SharedPage],
  ["/team/:id", TeamPage],
  ["/agents", AgentsPage],
  ["/agent/:name", AgentPage],
  ["/settings/:section?", SettingsPage],
] as const

/** The app's page paths, so Search offers only pages the router has. */
export const PAGE_PATHS = ROUTES.map(([path]) => path)

/** Every page but a chat. A pane passes its own address as `at`. */
export function Pages({ at }: { at?: string }) {
  return (
    <Routes location={at}>
      {ROUTES.map(([path, Page]) => <Route key={path} path={path} element={<Page />} />)}
      <Route path="*" element={<HomePage />} />
    </Routes>
  )
}
