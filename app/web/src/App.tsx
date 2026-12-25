import { Route, Routes } from "react-router"

import { AgentPage } from "@/app/agent-page"
import { AgentsPage } from "@/app/agents-page"
import { AppSidebar } from "@/app/app-sidebar"
import { Attention } from "@/app/attention"
import { HomePage } from "@/app/home-page"
import { KnowledgePage } from "@/app/knowledge-page"
import { ProjectPage } from "@/app/project-page"
import { SettingsPage } from "@/app/settings-page"
import { ShortcutsHost } from "@/app/shortcuts-host"
import { ThreadPage } from "@/app/thread-page"
import { ThreadsPage } from "@/app/threads-page"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"

export default function App() {
  return (
    <SidebarProvider className="h-full min-h-0">
      <ShortcutsHost>
        <Attention />
        <AppSidebar />
        <SidebarInset className="min-w-0 overflow-hidden">
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/project/:path" element={<ProjectPage />} />
            <Route path="/thread/:id" element={<ThreadPage />} />
            <Route path="/threads" element={<ThreadsPage />} />
            <Route path="/knowledge" element={<KnowledgePage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/agent/:name" element={<AgentPage />} />
            <Route path="/settings/:section?" element={<SettingsPage />} />
            <Route path="*" element={<HomePage />} />
          </Routes>
        </SidebarInset>
      </ShortcutsHost>
    </SidebarProvider>
  )
}
