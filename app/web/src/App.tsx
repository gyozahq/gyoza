import { useState } from "react"
import { Route, Routes, useLocation } from "react-router"

import { AgentPage } from "@/app/agent-page"
import { AgentsPage } from "@/app/agents-page"
import { Ask } from "@/app/ask"
import { AppSidebar } from "@/app/app-sidebar"
import { Attention } from "@/app/attention"
import { Backdrop, useTint } from "@/app/backdrop"
import { HomePage } from "@/app/home-page"
import { LearningPage } from "@/app/learning-page"
import { MemoryPage } from "@/app/memory-page"
import { KnowledgePage } from "@/app/knowledge-page"
import { ProjectPage } from "@/app/project-page"
import { SettingsPage } from "@/app/settings-page"
import { ShortcutsHost } from "@/app/shortcuts-host"
import { Workspace } from "@/app/workspace"
import { Dock } from "@/app/dock"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { useIsMobile } from "@/hooks/use-mobile"
import { ThreadsPage } from "@/app/threads-page"
import { useBackdrop } from "@/lib/backdrop"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"

export default function App() {
  useTint()
  const home = useLocation().pathname === "/"
  const mobile = useIsMobile()
  const [width, setWidth] = useState(() => Number(localStorage.getItem("sidebar-width")) || 256)
  const scene = useBackdrop().kind !== "none"
  const [open, setOpen] = useState(() => localStorage.getItem("sidebar") !== "hidden")
  const fold = (next: boolean) => { localStorage.setItem("sidebar", next ? "shown" : "hidden"); setOpen(next) }
  return (
    <SidebarProvider style={{ "--sidebar-width": width + "px" } as React.CSSProperties} open={open} onOpenChange={fold} data-scene={scene || undefined} className="relative isolate h-full min-h-0">
      <Backdrop home={home} />
      <SidebarTrigger className="fixed top-2 left-3 z-20 text-muted-foreground in-[.mac]:top-3 in-[.mac]:left-21" />
      <Dock>
        <ShortcutsHost>
          <Attention />
          <AppSidebar />
          <ResizablePanelGroup className="min-w-0">
            {open && !mobile && <>
              <ResizablePanel id="sidebar" minSize={184} maxSize="45%" defaultSize={width} groupResizeBehavior="preserve-pixel-size"
                onResize={({ inPixels }) => {
                  if (inPixels > 0) {
                    setWidth(inPixels)
                    localStorage.setItem("sidebar-width", String(inPixels))
                  }
                }} />
              <ResizableHandle aria-label="Resize sidebar" className="z-20 bg-transparent" />
            </>}
            <ResizablePanel id="work">
              <div className="flex h-full">
                <SidebarInset className="relative min-w-0 overflow-hidden">
                  <Routes>
                    <Route path="/" element={<HomePage />} />
                    <Route path="/project/:path" element={<ProjectPage />} />
                    <Route path="/thread/:id" element={<Workspace />} />
                    <Route path="/threads" element={<ThreadsPage />} />
                    <Route path="/knowledge" element={<KnowledgePage />} />
                    <Route path="/memory" element={<MemoryPage />} />
                    <Route path="/learning" element={<LearningPage />} />
                    <Route path="/agents" element={<AgentsPage />} />
                    <Route path="/agent/:name" element={<AgentPage />} />
                    <Route path="/settings/:section?" element={<SettingsPage />} />
                    <Route path="*" element={<HomePage />} />
                  </Routes>
                  <Ask />
                </SidebarInset>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ShortcutsHost>
      </Dock>
    </SidebarProvider>
  )
}
