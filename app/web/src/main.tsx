import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { HashRouter } from "react-router"

import App from "@/App"
import { FirstOpen } from "@/app/first-open"
import { WebAccess } from "@/app/web-access"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { accountBrowser, gyoza } from "@/lib/gyoza"
import { applyTextSize } from "@/lib/text-size"
import { fitKeyboard, keepSignedIn } from "@/lib/phone"
import "@/index.css"
import "@/phone.css"

const dark = matchMedia("(prefers-color-scheme: dark)")
const theme = () => document.documentElement.classList.toggle("dark", (localStorage.getItem("theme") ?? (dark.matches ? "dark" : "light")) === "dark")
// In the Mac app the window is glass, and its tint follows the theme picked here.
if ("__TAURI_INTERNALS__" in window && navigator.platform.startsWith("Mac")) {
  document.documentElement.classList.add("mac")
  const tint = () => void gyoza.windowTheme(localStorage.getItem("theme") as "light" | "dark" | null ?? null)
  new MutationObserver(tint).observe(document.documentElement, { attributeFilter: ["class"] })
  if (localStorage.getItem("theme")) tint()
}
dark.addEventListener("change", theme)
theme()
applyTextSize()
keepSignedIn()
fitKeyboard()

const queries = new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1 } } })

const resume = localStorage.getItem("resume-panes")
if (!location.hash && accountBrowser?.resume) history.replaceState(null, "", "#/thread/" + encodeURIComponent(accountBrowser.resume))
else if (!location.hash && resume && /^\/(thread|screen)\//.test(resume)) history.replaceState(null, "", "#" + resume)

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <TooltipProvider>
        <WebAccess>
          <HashRouter>
            <FirstOpen><App /></FirstOpen>
          </HashRouter>
        </WebAccess>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>
)
