import { useDndMonitor, useDraggable } from "@dnd-kit/core"
import { CheckIcon, ChevronDownIcon, Columns2Icon, Maximize2Icon, Minimize2Icon, PanelBottomIcon, PanelRightIcon, XIcon } from "lucide-react"
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { AgentPage } from "@/app/agent-page"
import { projectPath, recent, useAgents, useProjects, useThread } from "@/app/data"
import { Divisions, Edge, Mount } from "@/app/dock"
import { PaneContent } from "@/app/pane-content"
import { PageAction, PaneFocus } from "@/app/pane-focus"
import { chatId, paneName, paneProject } from "@/app/pane-name"
import { PaneIcon } from "@/app/pane-label"
import { PanePicker } from "@/app/pane-picker"
import { Pages } from "@/app/pages"
import { saveScreen, screenOf, screenPath } from "@/app/screen-store"
import { format, useBindings, useShortcut } from "@/app/shortcuts"
import { ThreadView, type Start } from "@/app/thread-page"
import { threadKey, update, useThreadState } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { desktop } from "@/lib/gyoza"
import { add, arranged, change, loadLayout, move, next, open, panes, remove, savedChat, type Pane, type Side, type Tree } from "@/lib/layout"
import { cn } from "@/lib/utils"
import { useConversationTitles } from "@/app/conversation-title"

const page = (path: string) => ({ id: crypto.randomUUID(), kind: "page" as const, path })

/** Moves the keyboard to a pane once its controls are in the page. */
function focusPane(id: string) {
  requestAnimationFrame(() => {
    const el = document.getElementById("pane-" + id)
    const input = el?.querySelector<HTMLElement>("textarea, [data-run-command], input:not([type=hidden]):not([type=file])")
    const to = input ?? el
    to?.focus({ preventScroll: true })
  })
}
const atPath = (tree: Tree, path: string) => panes(tree).find((p) => p.kind === "page" && p.path === path)
const sides: Side[] = ["left", "right", "up", "down"]

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") } catch { return null }
}

/** What an address asks of a screen. */
type Target = {
  /** Which screen: a project's folder, or the chat's address when it has none. */
  name: string
  project: string
  /** A page to show on it; empty to show it as it was left. */
  path: string
  nav: string
  start?: Start
  pane?: string
  cut?: Side
}
type Sent = (Partial<Start> & { screen?: string; pane?: string; cut?: Side; page?: string }) | null

/** The screen an address opens. Null on other pages, undefined while the chat's project is being read. */
function useTarget(): Target | null | undefined {
  const location = useLocation()
  const { pathname, key: nav } = location
  const state = location.state as Sent
  const [, kind, raw = ""] = pathname.split("/")
  const thread = kind === "thread" ? decodeURIComponent(raw) : ""
  const projects = useProjects()
  const own = projects.data?.find((p) => p.chats.some((c) => c.id === thread))
  const session = useThreadState(threadKey(thread))
  const remembered = localStorage.getItem("pane-project:" + pathname)
  const unknown = !state?.screen && !own && !thread.startsWith("new:") && !remembered
  const saved = useThread(unknown ? thread : "")
  if (kind === "screen") {
    const project = decodeURIComponent(raw)
    return { name: project, project, path: state?.page ?? "", nav, pane: state?.pane, cut: state?.cut }
  }
  if (!thread) return null
  const project = state?.screen || state?.folder || own?.path || remembered || session.folder || saved.data?.turns[0]?.cwd || ""
  if (!state && projects.isPending) return undefined
  if (!project && saved.isFetching && !saved.data) return undefined
  const start = state && ("text" in state || "forkFrom" in state) ? state as Start : undefined
  return { name: project || pathname, project, path: pathname, nav, start }
}

/**
 * The work area. A screen with a shell stays mounted while another page or project is shown,
 * so the shell keeps running until its pane is closed.
 */
export function Workspace() {
  const { pathname } = useLocation()
  const target = useTarget()
  const navigate = useNavigate()
  const projects = useProjects()
  const agents = useAgents()
  const [visited] = useState(() => new Map<string, Target>())
  if (target) visited.set(target.name, target)
  const kept = [...visited.values()].filter((s) =>
    s.name === target?.name || panes(screenOf(s.name)?.tree ?? page("/")).some((p) => p.kind === "terminal"))
  const nextVisited = new Map(kept.map((s) => [s.name, s]))
  visited.clear()
  nextVisited.forEach((s, name) => visited.set(name, s))

  // A cut on a page that is not a screen opens the screen of the project it is about.
  const cut = (side: Side) => {
    if (target !== null) return
    const [, kind, raw = ""] = pathname.split("/")
    const about = kind === "project" ? decodeURIComponent(raw)
      : kind === "agent" ? agents.data?.find((a) => a.name === decodeURIComponent(raw))?.project : ""
    const picked = projects.data?.find((p) => p.path === localStorage.getItem("lastProject")) ?? projects.data?.[0]
    const folder = about || picked?.path
    if (folder) navigate(screenPath(folder), { state: { page: pathname, cut: side } })
  }
  useShortcut("paneCutRight", () => cut("right"))
  useShortcut("paneCutDown", () => cut("down"))
  const show = (n: number) => {
    const project = projects.data?.[n]
    if (project) navigate(screenPath(project.path))
  }
  useShortcut("screen1", () => show(0))
  useShortcut("screen2", () => show(1))
  useShortcut("screen3", () => show(2))
  useShortcut("screen4", () => show(3))
  useShortcut("screen5", () => show(4))
  useShortcut("screen6", () => show(5))
  useShortcut("screen7", () => show(6))
  useShortcut("screen8", () => show(7))
  useShortcut("screen9", () => show(8))

  return (
    <>
      {target === null && <PageAction value={<SplitMenu cut={cut} />}><Pages /></PageAction>}
      {kept.map((s) => {
        const visible = s.name === target?.name
        return (
          <div key={s.name} inert={!visible} className={visible ? "flex min-h-0 flex-1 flex-col" : "invisible absolute inset-0 -z-10 flex flex-col"}>
            <WorkArea target={s} visible={visible} />
          </div>
        )
      })}
    </>
  )
}

function WorkArea({ target, visible }: { target: Target; visible: boolean }) {
  const { name, project, path } = target
  const navigate = useNavigate()
  const projects = useProjects()
  const agents = useAgents()
  const [initial] = useState(() => {
    const saved = screenOf(name)
    const tree: Tree = saved?.tree ?? page(path || projectPath(project))
    // A new chat picked for this screen keeps its agent after a reload.
    for (const p of panes(tree)) {
      if (p.kind === "page" && p.tool && chatId(p).startsWith("new:")) update(chatId(p), { settings: { tool: p.tool as Start["tool"] } })
    }
    return { ...saved, tree }
  })
  const [tree, setTree] = useState(initial.tree)
  const [route, setRoute] = useState("")
  const [address, setAddress] = useState(initial.path ?? "")
  const [selected, select] = useState(() => initial.selected ?? panes(initial.tree)[0].id)
  const [filled, fill] = useState(!!initial.filled)
  const [dragging, drag] = useState("")
  const [version, bump] = useState(0)
  const [layouts, setLayouts] = useState<Record<string, Tree>>(() => {
    const entries = Object.entries(read(`panes:${name}:named`) ?? {})
    return Object.fromEntries(entries.flatMap(([title, value]) => {
      const saved = loadLayout(value, desktop)
      return saved ? [[title, saved]] : []
    }))
  })
  useConversationTitles()
  const all = panes(tree)
  const current = all.find((p) => p.id === selected) ?? all[0]
  const chats = recent(projects.data)
  const thread = chatId(current) || ("thread" in current && current.thread) || undefined
  const state = useThreadState(threadKey(thread ?? ""))
  const owners = all.map((p) => paneProject(p, projects.data ?? [], project))
  const several = new Set(owners.filter(Boolean)).size > 1
  const folderOf = (p: Pane) => p.kind === "page"
    ? chats.find((c) => c.id === chatId(p))?.cwd || p.folder || paneProject(p, projects.data ?? [], project) || project
    : p.folder
  const folder = (current.kind === "page" && state.folder) || folderOf(current)
  const replace = (pane: Pane) => setTree((t) => change(t, pane.id, () => pane))
  const focus = (id: string) => {
    select(id)
    focusPane(id)
  }
  const empty = (of: Pane, at: string): Pane =>
    ({ id: crypto.randomUUID(), kind: "empty", folder: at, thread: chatId(of) || undefined, from: of.id })

  // Applies what a new address asks: show a page, pick a pane, or cut.
  if (route !== target.nav) {
    setRoute(target.nav)
    let shown = tree
    let id = target.pane && all.some((p) => p.id === target.pane) ? target.pane : current.id
    if (path) {
      setAddress(path)
      if (target.cut && !atPath(tree, path)) {
        const pane = page(path)
        shown = arranged(tree) ? add(tree, id, "right", pane) : pane
        id = pane.id
      } else if (route || initial.path !== path || atPath(tree, path)) {
        // A saved screen first shown at its own last address stays as it was left.
        ({ tree: shown, id } = open(tree, id, page(path)))
      }
    }
    if (target.cut) {
      const of = panes(shown).find((p) => p.id === id)!
      const half = empty(of, folderOf(of))
      shown = add(shown, id, target.cut, half)
      id = half.id
    }
    setTree(shown)
    select(id)
    if (path || target.pane || target.cut) fill(false)
  }
  useLayoutEffect(() => {
    if (target.cut || target.pane) history.replaceState({ ...history.state, usr: null }, "") // a reload must not repeat it
  }, [target.nav, target.cut, target.pane])
  useLayoutEffect(() => {
    if (project && path) localStorage.setItem("pane-project:" + path, project)
    saveScreen(name, { path: address, tree, selected, filled })
  }, [tree, name, address, selected, filled, project, path])
  useLayoutEffect(() => {
    if (!visible) return
    if (desktop && arranged(tree)) localStorage.setItem("resume-panes", project ? screenPath(project) : address)
    else localStorage.removeItem("resume-panes")
  }, [visible, tree, project, address])
  // Coming to a screen puts the keyboard in its selected pane. Tabbing into another pane selects it without moving the keyboard again.
  const selectedNow = useRef(current.id)
  selectedNow.current = current.id
  const split = arranged(tree)
  useLayoutEffect(() => { if (visible && split) focusPane(selectedNow.current) }, [visible, split, target.nav])

  function close(id: string) {
    const left = remove(tree, id)
    if (!left) {
      saveScreen(name)
      localStorage.removeItem("resume-panes")
      navigate("/")
      return
    }
    const closed = all.find((p) => p.id === id)
    const back = closed?.kind === "empty" ? panes(left).find((p) => p.id === closed.from) : undefined
    setTree(left)
    fill(false)
    if (id === current.id) focus((back ?? panes(left)[0]).id)
  }
  function insert(pane: Pane, side: Side, at = current.id) {
    const existing = pane.kind === "page" && atPath(tree, pane.path)
    setTree(existing ? move(tree, existing.id, at, side) : add(tree, at, side, pane))
    focus(existing ? existing.id : pane.id)
    fill(false)
  }
  function cut(side: Side, id = current.id) {
    const of = all.find((p) => p.id === id)!
    if (of.kind === "empty") return focus(of.id)
    insert(empty(of, id === current.id ? folder : folderOf(of)), side, id)
  }
  /** Puts what was picked in the empty half. A page already on the screen moves there instead. */
  function pick(into: string, pane: Pane) {
    const existing = pane.kind === "page" ? atPath(tree, pane.path) : undefined
    const base = existing ? remove(tree, existing.id)! : tree
    setTree(change(base, into, () => existing ?? pane))
    focus((existing ?? pane).id)
  }
  function tool(kind: "changes" | "run", toggle = false) {
    if (kind === "run" && !desktop) return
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
  }
  function save(title: string, without: string) {
    const layout = remove(tree, without)
    if (!layout) return
    const saved = { ...layouts, [title]: layout }
    localStorage.setItem(`panes:${name}:named`, JSON.stringify(saved))
    setLayouts(saved)
  }
  function shift(side: Side) {
    const to = next(tree, current.id, side) ?? all.find((p) => p !== current)
    if (!to) return
    setTree(move(tree, current.id, to.id, side))
    fill(false)
    focus(current.id)
  }
  useDndMonitor({
    onDragStart: ({ active }) => drag(String(active.id)),
    onDragCancel: () => drag(""),
    onDragEnd: ({ active, over }) => {
      drag("")
      if (!visible || !over?.data.current) return
      const { at, side } = over.data.current
      if (active.data.current?.path) insert(page(active.data.current.path), side, at)
      else {
        setTree(move(tree, String(active.id), at, side))
        focus(String(active.id))
      }
    },
  })
  const on = (fn: () => void) => () => { if (visible) fn() }
  useShortcut("run", on(() => tool("run")))
  useShortcut("changes", on(() => tool("changes", true)))
  useShortcut("paneCutRight", on(() => cut("right")))
  useShortcut("paneCutDown", on(() => cut("down")))
  useShortcut("paneClose", on(() => close(current.id)))
  useShortcut("paneFill", on(() => fill(!filled)))
  useShortcut("paneNext", on(() => focus(all[(all.indexOf(current) + 1) % all.length].id)))
  useShortcut("paneLeft", on(() => shift("left")))
  useShortcut("paneRight", on(() => shift("right")))
  useShortcut("paneUp", on(() => shift("up")))
  useShortcut("paneDown", on(() => shift("down")))
  useShortcut("paneResize", on(() => {
    if (filled || all.length < 2) return
    const panel = document.getElementById("pane-" + current.id)?.closest("[data-panel]")
    const gap = [panel?.nextElementSibling, panel?.previousElementSibling].find((el) => el?.matches('[role="separator"]'))
    if (gap instanceof HTMLElement) gap.focus()
  }))

  return (
    <div className="min-h-0 flex-1">
      <Divisions key={version} tree={filled ? current : tree} resize={(id, sizes) =>
        setTree((t) => change(t, id, (node) => ({ ...node, sizes })))} />
      {all.map((p, n) => {
        const id = chatId(p)
        const active = visible && current.id === p.id
        const dir = current.id === p.id ? folder : folderOf(p)
        const agent = p.kind === "page" && p.path.startsWith("/agent/") ? decodeURIComponent(p.path.slice(7)) : ""
        const owner = agents.data?.find((a) => a.name === agent)?.project || owners[n]
        const label = paneName(p, chats)
        const alone = all.length === 1 && !!id
        const top = <Top id={p.id} folder={several && !alone && !id ? owner : ""} title={alone ? "" : label} active={active} filled={filled}
          empty={p.kind === "empty"} cut={(side) => cut(side, p.id)} close={() => close(p.id)}
          toggle={() => { select(p.id); fill(!filled); focus(p.id) }}
          open={all.length > 1 ? all.map((o) => ({ id: o.id, name: paneName(o, chats), icon: <PaneIcon pane={o} chats={chats} />, current: o.id === current.id })) : []}
          go={(to) => { if (filled) fill(false); focus(to) }} />
        return (
          <Mount key={p.id} id={p.id} layout={filled ? current : tree}>
            <PaneFocus value={active}>
              <section aria-label={label} aria-current={active && all.length > 1 ? "true" : undefined} id={"pane-" + p.id} data-pane="" data-current={active || undefined} data-path={p.kind === "page" ? p.path : undefined}
                tabIndex={-1} className="relative flex h-full min-w-0 flex-col overflow-hidden outline-none"
                // A menu drawn outside the pane reports here too; it must not take the selection back.
                onPointerDownCapture={(e) => e.currentTarget.contains(e.target as Node) && select(p.id)}
                onFocusCapture={(e) => e.currentTarget.contains(e.target) && select(p.id)}>
                {p.kind === "page" && id ?
                  <ThreadView key={id} id={id} top={top} fallback={dir} start={p.path === path ? target.start : undefined}
                    panel={all.some((item) => item.kind === "changes" && item.thread === id)}
                    review={(toggle) => tool("changes", toggle)}
                    openPath={(file) => insert({ id: crypto.randomUUID(), kind: "file", folder: dir, path: file.startsWith(dir + "/") ? file.slice(dir.length + 1) : file }, "right", p.id)}
                    openConversation={(root) => insert(page(`/conversation/${encodeURIComponent(root)}`), "right", p.id)}
                    savedAs={(saved) => {
                      setTree((t) => savedChat(t, id, saved))
                      localStorage.setItem("pane-project:" + saved, owner || project)
                      if (visible && p.path === path) navigate(saved, { replace: true, state: { screen: project } })
                    }} />
                  : <>
                    {top}
                    <div className="min-h-0 flex-1">
                      {p.kind === "empty" ? <PanePicker pane={p} layouts={layouts} pick={(picked) => pick(p.id, picked)}
                          restore={restore} save={(title) => save(title, p.id)} close={() => close(p.id)} several={all.length > 2} />
                        : p.kind !== "page" ? <PaneContent pane={p} replace={replace} wide={filled} />
                        : agent ? <AgentPage agentName={agent} />
                        : <Pages at={p.path} />}
                    </div>
                  </>}
                {visible && dragging && dragging !== p.id && sides.map((side) => <Edge key={side} id={p.id} side={side} />)}
              </section>
            </PaneFocus>
          </Mount>
        )
      })}
    </div>
  )
}

type OpenPane = { id: string; name: string; icon: ReactNode; current: boolean }

function Top({ id, folder, title, active, filled, empty, cut, toggle, close, open, go }: {
  id: string; folder: string; title: string; active: boolean; filled: boolean; empty: boolean
  cut: (side: Side) => void; toggle: () => void; close: () => void; open: OpenPane[]; go: (id: string) => void
}) {
  const drag = useDraggable({ id })
  const keys = useBindings()
  const at = open.findIndex((o) => o.id === id)
  // A picked pane takes the keyboard, so the menu must not take it back.
  const chose = useRef(false)
  const name = title && <span className="truncate font-medium" title={title}>{title}</span>
  return (
    <header className={cn("flex h-12 min-w-0 shrink-0 items-center gap-1 px-2 text-sm max-md:pl-12", title && open.length > 1 && "min-w-40")}>
      <div ref={drag.setNodeRef} {...drag.listeners} onDoubleClick={toggle}
        className={cn("flex h-full min-w-0 flex-1 cursor-grab items-center gap-2 pl-2 select-none", !active && "text-muted-foreground")}>
        {title && open.length > 1 ? (
          <DropdownMenu onOpenChange={(o) => { if (o) chose.current = false }}>
            <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={cn("-ml-2 min-w-0 max-w-full shrink justify-start gap-1.5 overflow-hidden px-2", !active && "text-muted-foreground")}
              aria-label={`${title}, pane ${at + 1} of ${open.length}. Switch pane`} title={`Switch pane (${format(keys.paneNext)} for the next)`} />}>
              <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", active ? "bg-foreground/70" : "bg-transparent")} />
              {name}<ChevronDownIcon className="opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64" finalFocus={() => !chose.current}>
              <DropdownMenuGroup>
                <DropdownMenuLabel className="flex justify-between font-normal text-muted-foreground">Open panes<DropdownMenuShortcut>{format(keys.paneNext)}</DropdownMenuShortcut></DropdownMenuLabel>
                {open.map((o) => (
                  <DropdownMenuItem key={o.id} aria-current={o.current ? "true" : undefined} onClick={() => { chose.current = true; go(o.id) }}>
                    {o.icon} <span className="min-w-0 flex-1 truncate">{o.name}</span>{o.current && <CheckIcon className="ml-auto" aria-label="Current pane" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : name}
        {folder && <Link to={projectPath(folder)} draggable={false} className="truncate text-muted-foreground hover:text-foreground">{folder.split("/").pop()}</Link>}
      </div>
      <SplitMenu cut={cut} pane={{ empty, filled, toggle, close }} />
    </header>
  )
}

function SplitMenu({ cut, pane }: {
  cut: (side: Side) => void
  pane?: { empty: boolean; filled: boolean; toggle: () => void; close: () => void }
}) {
  const keys = useBindings()
  // After a choice the new pane takes the keyboard, so the menu must not take it back.
  const chose = useRef(false)
  const items = [
    { name: "Split right", Icon: PanelRightIcon, chord: keys.paneCutRight, run: () => cut("right"), off: pane?.empty },
    { name: "Split down", Icon: PanelBottomIcon, chord: keys.paneCutDown, run: () => cut("down"), off: pane?.empty },
    ...(pane ? [
      { name: pane.filled ? "Restore" : "Fill", Icon: pane.filled ? Minimize2Icon : Maximize2Icon, chord: keys.paneFill, run: pane.toggle, off: false },
      { name: "Close", Icon: XIcon, chord: keys.paneClose, run: pane.close, off: false },
    ] : []),
  ]
  return (
      <DropdownMenu onOpenChange={(open) => { if (open) chose.current = false }}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" title="Split screen" aria-label="Split screen" />}>
          <Columns2Icon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" finalFocus={() => !chose.current}>
          {items.map((item) => (
            <DropdownMenuItem key={item.name} disabled={item.off} onClick={() => { chose.current = true; item.run() }}>
              <item.Icon /> {item.name}<DropdownMenuShortcut>{format(item.chord)}</DropdownMenuShortcut>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
  )
}
