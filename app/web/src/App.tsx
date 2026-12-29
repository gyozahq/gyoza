import { useRef, useState } from "react"
import { useLocation } from "react-router"

import { AppSidebar } from "@/app/app-sidebar"
import { Attention } from "@/app/attention"
import { Backdrop } from "@/app/backdrop"
import { useTint } from "@/app/backdrop-tint"
import { Connection } from "@/app/connection"
import { ShortcutsHost } from "@/app/shortcuts-host"
import { Workspace } from "@/app/workspace"
import { Dock } from "@/app/dock"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { useIsMobile } from "@/hooks/use-mobile"
import { useBackdrop } from "@/lib/backdrop"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"

export default function App() {
  useTint()
  const home = useLocation().pathname === "/"
  const mobile = useIsMobile()
  const [width, setWidth] = useState(() => Number(localStorage.getItem("sidebar-width")) || 256)
  const pixels = useRef(width)
  const shell = useRef<HTMLDivElement>(null)
  const scene = useBackdrop().kind !== "none"
  const [open, setOpen] = useState(() => localStorage.getItem("sidebar") !== "hidden")
  const fold = (next: boolean) => { localStorage.setItem("sidebar", next ? "shown" : "hidden"); setOpen(next) }
  return (
    <SidebarProvider style={{ "--sidebar-width": width + "px" } as React.CSSProperties} open={open} onOpenChange={fold} data-scene={scene || undefined} className="relative isolate h-full min-h-0">
      <div ref={shell} className="contents">
      <Backdrop home={home} />
      <Connection />
      <SidebarTrigger className="fixed top-2 left-3 z-20 text-muted-foreground in-[.mac]:top-3 in-[.mac]:left-21" />
      <Dock>
        <ShortcutsHost>
          <Attention />
          <AppSidebar />
          <ResizablePanelGroup className="min-w-0" onLayoutChanged={(_, meta) => {
            if (meta.isUserInteraction && pixels.current > 0) {
              setWidth(pixels.current)
              localStorage.setItem("sidebar-width", String(pixels.current))
            }
          }}>
            {open && !mobile && <>
              <ResizablePanel id="sidebar" minSize={184} maxSize="45%" defaultSize={width} groupResizeBehavior="preserve-pixel-size"
                onResize={({ inPixels }) => {
                  if (inPixels > 0) {
                    pixels.current = Math.round(inPixels)
                    shell.current?.style.setProperty("--sidebar-width", pixels.current + "px")
                  }
                }} />
              <ResizableHandle aria-label="Resize sidebar" className="z-20 bg-transparent" />
            </>}
            <ResizablePanel id="work">
              <div className="flex h-full">
                <SidebarInset className="relative min-w-0 overflow-hidden">
                  <Workspace />
                </SidebarInset>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ShortcutsHost>
      </Dock>
      </div>
    </SidebarProvider>
  )
}
