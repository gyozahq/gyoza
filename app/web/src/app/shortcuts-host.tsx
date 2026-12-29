import { useEffect, useState } from "react"
import { useLocation, useNavigate } from "react-router"

import { recent, threadPath, useProjects } from "@/app/data"
import { inOrder } from "@/app/thread-list-data"
import { currentThreadId, stop, threadKey } from "@/app/thread-store"
import {
  availableActions, binding, closeTop, fire, format, matches, overlayOpen, recordingNow, useBindings, type ActionId,
} from "@/app/shortcuts"
import { desktop } from "@/lib/gyoza"
import { useSidebar } from "@/components/ui/sidebar-context"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import { Rows } from "@/app/page"
import { Row } from "@/app/settings/parts"
import { resetTextSize, stepTextSize } from "@/lib/text-size"

/** The shortcuts list: every action and the keys it uses now. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const now = useBindings()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton>
        <DialogHeader>
          <DialogTitle>Shortcuts</DialogTitle>
          <DialogDescription>Everyday actions and the keys that run them. Change them in Settings.</DialogDescription>
        </DialogHeader>
        <Rows className="max-h-[min(28rem,70vh)] overflow-y-auto">
          {availableActions(desktop).map((a) => (
            <Row key={a.id} title={a.title} about={a.about}>
              <Kbd>{format(now[a.id])}</Kbd>
            </Row>
          ))}
        </Rows>
      </DialogContent>
    </Dialog>
  )
}

const currentThread = (pathname: string) => {
  const id = currentThreadId(pathname)
  return id ? threadKey(id) : ""
}

/** One keydown listener for every action in the shared table. */
export function ShortcutsHost({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const projects = useProjects()
  const { toggleSidebar } = useSidebar()
  const [listing, setListing] = useState(false)

  useEffect(() => {
    const threads = () => inOrder(recent(projects.data))
    const step = (dir: 1 | -1) => {
      const list = threads()
      if (!list.length) return
      const here = currentThread(pathname)
      const at = list.findIndex((c) => threadKey(c.id) === here)
      const next = list[(at < 0 ? (dir > 0 ? -1 : 0) : at) + dir] ?? list[dir > 0 ? 0 : list.length - 1]
      if (next) navigate(threadPath(next))
    }
    const stopTurn = () => {  // only ever the thread on screen
      const here = currentThread(pathname)
      if (here) stop(here)
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || recordingNow()) return
      if (e.target instanceof Element && e.target.closest(".xterm") && !e.metaKey && !(e.ctrlKey && e.altKey)) return
      const open = overlayOpen()

      if (matches(e, binding("escape"))) {
        if (open) return
        if (listing) { setListing(false); e.preventDefault(); return }
        if (closeTop()) { e.preventDefault(); e.stopPropagation(); return }
        stopTurn()
        return
      }
      // Plus is Shift and = on many keyboards, so Larger text takes either.
      const hit = availableActions(desktop).find((a) => !a.fixed && a.id !== "recall" && a.id !== "escape"
        && (matches(e, binding(a.id)) || (a.id === "textBigger" && matches(e, { ...binding(a.id), shift: true }))))
      if (!hit || (open && hit.id !== "shortcuts" && !hit.id.startsWith("text"))) return
      if (hit.id === "find" && !currentThread(pathname)) return // no thread on screen: the browser's own find
      e.preventDefault()
      const run: Partial<Record<ActionId, () => void>> = {
        shortcuts: () => setListing((v) => !v),
        nextThread: () => step(1),
        prevThread: () => step(-1),
        newThread: () => navigate("/"),
        search: () => fire("search"),
        ask: () => fire("ask"),
        settings: () => navigate("/settings"),
        sidebar: () => toggleSidebar(),
        textBigger: () => stepTextSize(1),
        textSmaller: () => stepTextSize(-1),
        textReset: resetTextSize,
        back: () => navigate(-1),
        forward: () => navigate(1),
        changes: () => fire("changes"),
        run: () => fire("run"),
        modelMenu: () => fire("modelMenu"),
        accessMenu: () => fire("accessMenu"),
      }
      if (hit.id.startsWith("pane")) e.stopPropagation()
      const handler = run[hit.id]
      if (handler) handler()
      else fire(hit.id)
    }

    addEventListener("keydown", onKey, true)
    return () => removeEventListener("keydown", onKey, true)
  }, [navigate, pathname, projects.data, toggleSidebar, listing])

  return (
    <>
      {children}
      <ShortcutsDialog open={listing} onOpenChange={setListing} />
    </>
  )
}
