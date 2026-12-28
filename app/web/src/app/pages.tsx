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

/** Every page but a chat. A pane passes its own address as `at`. */
export function Pages({ at }: { at?: string }) {
  return (
    <Routes location={at}>
      <Route path="/" element={<HomePage />} />
      <Route path="/project/:path" element={<ProjectPage />} />
      <Route path="/threads" element={<ThreadsPage />} />
      <Route path="/knowledge" element={<KnowledgePage />} />
      <Route path="/memory" element={<MemoryPage />} />
      <Route path="/needs" element={<NeedsPage />} />
      <Route path="/pulls" element={<PullsPage />} />
      <Route path="/learning" element={<LearningPage />} />
      <Route path="/personal/:name" element={<PersonalPage />} />
      <Route path="/shared/:id" element={<SharedPage />} />
      <Route path="/team/:id" element={<TeamPage />} />
      <Route path="/agents" element={<AgentsPage />} />
      <Route path="/agent/:name" element={<AgentPage />} />
      <Route path="/settings/:section?" element={<SettingsPage />} />
      <Route path="*" element={<HomePage />} />
    </Routes>
  )
}
