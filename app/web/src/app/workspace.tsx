import { useDndMonitor, useDraggable } from "@dnd-kit/core"
import { Maximize2Icon, Minimize2Icon, PlusIcon, XIcon } from "lucide-react"
import { useLayoutEffect, useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { Arrange } from "@/app/arrange"
import { projectPath, recent, useProjects, useThread } from "@/app/data"
import { Divisions, Edge, Mount } from "@/app/dock"
import { PaneContent } from "@/app/pane-content"
import { PaneFocus } from "@/app/pane-focus"
import { PanePage, pageTitle } from "@/app/pane-page"
import { PanePick } from "@/app/pane-pick"
import { useShortcut } from "@/app/shortcuts"
import { ThreadView, type Start } from "@/app/thread-page"
import { threadKey, useThreadState } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import { chatTitle, desktop } from "@/lib/gyoza"
import { add, change, move, next, panes, loadLayout, savedChat, remove, type Pane, type Side, type Tree } from "@/lib/layout"
import { cn } from "@/lib/utils"

const page = (path: string): Pane => ({ id: crypto.randomUUID(), kind: "page", path })
const chatId = (p: Pane) => p.kind === "page" && p.path.startsWith("/thread/") ? decodeURIComponent(p.path.slice(8)) : ""
const atPath = (tree: Tree, path: string) => panes(tree).find((p) => p.kind === "page" && p.path === path)
const sides: Side[] = ["left", "right", "up", "down"]

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") } catch { return null }
}

function folderOf(p: Pane, chats: { id: string; cwd: string }[], fallback: string) {
  if (p.kind === "page") {
    if (p.path.startsWith("/project/")) return decodeURIComponent(p.path.slice(9))
    const id = chatId(p)
    return chats.find((c) => c.id === id)?.cwd || p.folder || fallback
  }
  return p.folder || fallback
}

export function Workspace() {
  const { pathname, state } = useLocation()
  const id = pathname.startsWith("/thread/") ? decodeURIComponent(pathname.slice(8)) : ""
  const projects = useProjects()
  const project = projects.data?.find((p) => p.chats.some((c) => c.id === id))
  const session = useThreadState(threadKey(id))
  const remembered = id ? localStorage.getItem("pane-project:" + pathname) : ""
  const thread = useThread(project || id.startsWith("new:") || remembered || !id ? "" : id)
  const fromPath = pathname.startsWith("/project/") ? decodeURIComponent(pathname.slice(9)) : ""
  const folder = state?.folder || fromPath || project?.path || remembered || session.folder || thread.data?.turns[0]?.cwd
    || localStorage.getItem("lastProject") || projects.data?.[0]?.path || ""
  if (id && !state && projects.isPending) return null
  if (id && !folder && thread.isFetching && !thread.data) return null
  return <WorkArea project={folder} path={pathname} start={state} />
}

function WorkArea({ project, path, start }: { project: string; path: string; start?: Start }) {
  const navigate = useNavigate()
  const projects = useProjects()
  const key = "panes"
  const [initial] = useState(() => {
    const saved = read(key) ?? read("panes:" + (project || path))
    const old = loadLayout(saved?.tree ?? saved, desktop)
    if (!old) return page(path)
    if (saved?.path === path || atPath(old, path) || !saved?.path) return old
    const target = panes(old).find(chatId) ?? panes(old)[0]
    return change(old, target.id, () => page(path))
  })
  const [tree, setTree] = useState(initial)
  const navigation = useLocation().key
  const [route, setRoute] = useState(navigation)
  const [selected, select] = useState(() => (atPath(initial, path) ?? panes(initial)[0]).id)
  const [filled, fill] = useState(false)
  const [menu, show] = useState(false)
  const [dragging, drag] = useState("")
  const [version, bump] = useState(0)
  const [layouts, setLayouts] = useState<Record<string, Tree>>(() => {
    const entries = Object.entries(read(key + ":named") ?? read("panes:" + (project || path) + ":named") ?? {})
    return Object.fromEntries(entries.flatMap(([name, value]) => {
      const saved = loadLayout(value, desktop)
      return saved ? [[name, saved]] : []
    }))
  })
  const all = panes(tree)
  const current = all.find((p) => p.id === selected) ?? all[0]
  const chats = recent(projects.data)
  const thread = chatId(current) || ("thread" in current && current.thread) || undefined
  const state = useThreadState(threadKey(thread ?? ""))
  const folder = current.kind === "page"
    ? state.folder || chats.find((c) => c.id === thread)?.cwd || current.folder || folderOf(current, chats, project)
    : current.folder || project
  const mixed = new Set(all.map((p) => folderOf(p, chats, project)).filter(Boolean)).size > 1
  const replace = (pane: Pane) => setTree((t) => change(t, pane.id, () => pane))
  const focus = (id: string) => {
    select(id)
    requestAnimationFrame(() => {
      const el = document.getElementById("pane-" + id)
      const input = el?.querySelector<HTMLElement>("textarea, [data-run-command], input:not([type=hidden]):not([type=file])")
      const target = input ?? el
      target?.focus({ preventScroll: true })
    })
  }

  // A sidebar click selects an existing page or replaces the selected pane.
  if (route !== navigation) {
    setRoute(navigation)
    const found = atPath(tree, path)
    const opened = found ?? page(path)
    if (!found) setTree(change(tree, current.id, () => opened))
    select(opened.id)
    fill(false)
  }
  useLayoutEffect(() => {
    if (project) localStorage.setItem("pane-project:" + path, project)
    localStorage.setItem(key, JSON.stringify({ path, tree }))
    if (desktop && (all.length > 1 || current.kind !== "page")) localStorage.setItem("resume-panes", path)
    else localStorage.removeItem("resume-panes")
  }, [tree, key, path, project, all.length, current.kind])

  function close(id: string) {
    const left = remove(tree, id)
    if (!left) {
      localStorage.removeItem(key)
      localStorage.removeItem("resume-panes")
      if (path !== "/") navigate("/")
      else {
        const home = page("/")
        setTree(home)
        select(home.id)
      }
      return
    }
    setTree(left)
    fill(false)
    if (id === current.id) focus(panes(left)[0].id)
  }
  function insert(pane: Pane, side: Side, at = current.id) {
    const existing = pane.kind === "page" && atPath(tree, pane.path)
    setTree(existing ? move(tree, existing.id, at, side) : add(tree, at, side, pane))
    focus(existing ? existing.id : pane.id)
    fill(false)
    show(false)
  }
  function cut(side: Side, at = current.id) {
    fill(false)
    const empty: Pane = { id: crypto.randomUUID(), kind: "empty", folder: folderOf(all.find((p) => p.id === at) ?? current, chats, folder) }
    setTree((t) => add(t, at, side, empty))
    focus(empty.id)
  }
  function place(empty: Pane, pane: Pane) {
    setTree((t) => change(t, empty.id, () => pane))
    focus(pane.id)
  }
  function tool(kind: "changes" | "run", toggle = false) {
    const found = all.find((p) => p.kind === kind && p.thread === thread && p.folder === folder)
    if (found && toggle) close(found.id)
    else if (found) { fill(false); focus(found.id) }
    else insert({ id: crypto.randomUUID(), kind, folder, thread }, "right")
  }
  function restore(layout: Tree) {
    setTree(layout)
    bump(version + 1)
    focus(panes(layout)[0].id)
    fill(false)
    show(false)
  }
  function shift(side: Side) {
    const target = next(tree, current.id, side) ?? all.find((p) => p !== current)
    if (!target) return
    setTree(move(tree, current.id, target.id, side))
    fill(false)
    focus(current.id)
  }
  useDndMonitor({
    onDragStart: ({ active }) => drag(String(active.id)),
    onDragCancel: () => drag(""),
    onDragEnd: ({ active, over }) => {
      drag("")
      if (!over?.data.current) return
      const { at, side } = over.data.current
      if (active.data.current?.path) insert(page(active.data.current.path), side, at)
      else {
        setTree(move(tree, String(active.id), at, side))
        focus(String(active.id))
      }
    },
  })
  useShortcut("run", () => tool("run"))
  useShortcut("changes", () => tool("changes", true))
  useShortcut("paneCutRight", () => cut("right"))
  useShortcut("paneCutDown", () => cut("down"))
  useShortcut("paneMenu", () => show(true))
  useShortcut("paneClose", () => close(current.id))
  useShortcut("paneFill", () => fill(!filled))
  useShortcut("paneNext", () => focus(all[(all.indexOf(current) + 1) % all.length].id))
  useShortcut("paneLeft", () => shift("left"))
  useShortcut("paneRight", () => shift("right"))
  useShortcut("paneUp", () => shift("up"))
  useShortcut("paneDown", () => shift("down"))
  useShortcut("paneResize", () => {
    if (filled || all.length < 2) return
    const panel = document.getElementById("pane-" + current.id)?.closest("[data-panel]")
    const gap = [panel?.nextElementSibling, panel?.previousElementSibling].find((el) => el?.matches('[role="separator"]'))
    if (gap instanceof HTMLElement) gap.focus()
  })

  return (
    <div className="h-full min-h-0 flex-1">
      <Divisions key={version} tree={filled ? current : tree} resize={(id, sizes) =>
        setTree((t) => change(t, id, (node) => ({ ...node, sizes })))} />
      {all.map((p) => {
        const id = chatId(p)
        const active = current.id === p.id
        const chat = chats.find((c) => c.id === id)
        const dir = folderOf(p, chats, active ? folder : project)
        const projectName = projects.data?.find((item) => item.path === dir)?.name || dir.split("/").pop() || ""
        const label = p.kind === "empty" ? "New pane"
          : p.kind === "page" ? id ? chatTitle(chat?.title || "Chat") : pageTitle(p.path, projectName)
          : p.kind === "file" ? p.path?.split("/").pop() || "Files" : { run: "Run", changes: "Changes", terminal: "Terminal" }[p.kind]
        const top = <Top id={p.id} folder={dir} title={all.length === 1 && id ? "" : label} project={mixed ? projectName : ""}
          active={active} filled={filled} cut={() => { select(p.id); cut("right", p.id) }}
          toggle={() => fill(!filled)} close={() => close(p.id)} />
        return (
          <Mount key={p.id} id={p.id}>
            <PaneFocus value={active}>
              <section aria-label={label} id={"pane-" + p.id} data-pane="" data-current={active || undefined} data-path={p.kind === "page" ? p.path : undefined}
                tabIndex={-1} className="relative flex h-full min-w-0 flex-col overflow-hidden outline-none"
                onPointerDownCapture={() => select(p.id)} onFocusCapture={() => select(p.id)}>
                {p.kind === "page" && id ?
                  <ThreadView key={id} id={id} top={top} fallback={dir} start={p.path === path ? start : undefined}
                    panel={all.some((item) => item.kind === "changes" && item.thread === id)}
                    review={(toggle) => tool("changes", toggle)}
                    openPath={(file) => insert({ id: crypto.randomUUID(), kind: "file", folder: dir, path: file.startsWith(dir + "/") ? file.slice(dir.length + 1) : file }, "right", p.id)}
                    savedAs={(saved) => {
                      setTree((t) => savedChat(t, id, saved))
                      localStorage.setItem("pane-project:" + saved, project)
                      if (p.path === path) navigate(saved, { replace: true })
                    }} />
                  : <>
                    {top}
                    <div className="min-h-0 flex-1 overflow-hidden">
                      {p.kind === "empty" ? <PanePick folder={p.folder} close={() => close(p.id)}
                        setFolder={(next) => replace({ ...p, folder: next })}
                        pick={(pane) => place(p, pane)} />
                        : p.kind === "page" ? <PanePage path={p.path} />
                        : <PaneContent pane={p} replace={replace} wide={filled} />}
                    </div>
                  </>}
                {dragging && dragging !== p.id && sides.map((side) => <Edge key={side} id={p.id} side={side} />)}
              </section>
            </PaneFocus>
          </Mount>
        )
      })}
      {menu && <Arrange folder={folder} thread={thread} layouts={layouts} insert={insert} close={() => show(false)} restore={restore}
        single={() => restore(chatId(current) ? current : all.find(chatId) ?? page(path))}
        save={(name) => {
          const saved = { ...layouts, [name]: tree }
          localStorage.setItem(key + ":named", JSON.stringify(saved))
          setLayouts(saved)
          show(false)
        }} />}
    </div>
  )
}

function Top({ id, folder, title, project, active, filled, cut, toggle, close }: {
  id: string; folder: string; title: string; project: string; active: boolean; filled: boolean
  cut: () => void; toggle: () => void; close: () => void
}) {
  const drag = useDraggable({ id })
  return (
    <header className="group/top flex h-12 min-w-0 shrink-0 items-center gap-1 px-2 text-sm">
      <div ref={drag.setNodeRef} {...drag.listeners} onDoubleClick={toggle}
        className={cn("flex h-full min-w-0 flex-1 cursor-grab items-center gap-2 pl-2 select-none", !active && "text-muted-foreground")}>
        {folder && (!title || project) && <Link to={projectPath(folder)} draggable={false} className="truncate text-muted-foreground hover:text-foreground">{project || folder.split("/").pop()}</Link>}
        <span className="truncate font-medium" title={title}>{title}</span>
      </div>
      <div className="flex">
        <Button variant="ghost" size="icon-xs" title="Cut right" aria-label="Cut right" onClick={cut}><PlusIcon /></Button>
        <Button variant="ghost" size="icon-xs" title={filled ? "Restore pane" : "Fill pane"} aria-label={filled ? "Restore pane" : "Fill pane"} onClick={toggle}>{filled ? <Minimize2Icon /> : <Maximize2Icon />}</Button>
        <Button variant="ghost" size="icon-xs" title="Close pane" aria-label="Close pane" onClick={close}><XIcon /></Button>
      </div>
    </header>
  )
}
