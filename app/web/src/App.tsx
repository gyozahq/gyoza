import { Route, Routes } from "react-router"

import { AppSidebar } from "@/app/app-sidebar"
import { HomePage } from "@/app/home-page"
import { ProjectPage } from "@/app/project-page"
import { ThreadPage } from "@/app/thread-page"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"

export default function App() {
  return (
    <SidebarProvider className="h-full min-h-0">
      <AppSidebar />
      <SidebarInset className="min-w-0 overflow-hidden">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/project/:path" element={<ProjectPage />} />
          <Route path="/thread/:id" element={<ThreadPage />} />
          <Route path="*" element={<HomePage />} />
        </Routes>
      </SidebarInset>
    </SidebarProvider>
  )
}
