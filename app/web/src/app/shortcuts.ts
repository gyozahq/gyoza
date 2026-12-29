import { useEffect, useRef, useSyncExternalStore } from "react"

/** One key combination. `code` is the physical key so ⇧] still matches after Shift changes `key`. */
export type Chord = { code: string; key: string; meta: boolean; shift: boolean; alt: boolean }

export type ActionId =
  | "paneCutRight" | "paneCutDown" |"paneNext" | "paneFill" | "paneClose" | "paneResize" | "paneLeft" | "paneRight" | "paneUp" | "paneDown"
  | "shortcuts" | "escape" | "nextThread" | "prevThread" | "changes" | "run"
  | "modelMenu" | "accessMenu" | "voice" | "newThread" | "search" | "find" | "settings" | "sidebar"
  | `screen${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "textBigger" | "textSmaller" | "textReset" | "recall" |"ask" | "back" | "forward" | "send" | "newline"

export type Action = {
  id: ActionId
  title: string
  about?: string
  chord: Chord
  /** Typing keys stay as they are; everything else can be rebound. */
  fixed?: boolean
  /** Only works in the desktop app. */
  desktopOnly?: boolean
}

const KEY = "shortcuts"
const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)

const chord = (code: string, key: string, mods: Partial<Chord> = {}): Chord =>
  ({ code, key, meta: false, shift: false, alt: false, ...mods })

/** Every action the handler, the list and Settings read. */
export const ACTIONS: Action[] = [
  { id: "shortcuts", title: "Show shortcuts", chord: chord("Slash", "/", { meta: true }) },
  { id: "escape", title: "Close or stop", about: "Closes what is open, then stops this thread's running turn.", chord: chord("Escape", "Escape") },
  { id: "nextThread", title: "Next thread", chord: chord("BracketRight", "]", { meta: true, shift: true }) },
  { id: "prevThread", title: "Previous thread", chord: chord("BracketLeft", "[", { meta: true, shift: true }) },
  { id: "changes", title: "Changes panel", chord: chord("KeyC", "c", { meta: true, shift: true }) },
  { id: "run", title: "Run", chord: chord("KeyJ", "j", { meta: true }), desktopOnly: true },
  { id: "modelMenu", title: "Model menu", chord: chord("KeyM", "m", { meta: true, shift: true }) },
  { id: "accessMenu", title: "Access menu", chord: chord("KeyA", "a", { meta: true, shift: true }) },
  { id: "voice", title: "Voice input", about: "Press to talk, press again to stop. Desktop app only.", chord: chord("KeyS", "s", { meta: true, shift: true }), desktopOnly: true },
  { id: "newThread", title: "New chat", chord: chord("KeyN", "n", { meta: true }) },
  { id: "ask", title: "Ask Gyoza", about: "Goes to the box on Home.", chord: chord("KeyI", "i", { meta: true }) },
  { id: "search", title: "Search", chord: chord("KeyK", "k", { meta: true }) },
  { id: "find", title: "Find in thread", about: "Finds text in the open thread.", chord: chord("KeyF", "f", { meta: true }) },
  { id: "settings", title: "Settings", chord: chord("Comma", ",", { meta: true }) },
  { id: "sidebar", title: "Show or hide the sidebar", chord: chord("KeyB", "b", { meta: true }) },
  { id: "textBigger", title: "Larger text", chord: chord("Equal", "=", { meta: true }) },
  { id: "textSmaller", title: "Smaller text", chord: chord("Minus", "-", { meta: true }) },
  { id: "textReset", title: "Default text size", chord: chord("Digit0", "0", { meta: true }) },
  { id: "paneCutRight", title: "Cut pane to the right", chord: chord("KeyD", "d", { meta: true }) },
  { id: "paneCutDown", title: "Cut pane down", chord: chord("KeyD", "d", { meta: true, shift: true }) },
  { id: "paneNext", title: "Focus next pane", chord: chord("Period", ".", { meta: true, alt: true }) },
  { id: "paneFill", title: "Fill or restore pane", chord: chord("Enter", "Enter", { meta: true, alt: true }) },
  { id: "paneClose", title: "Close pane", chord: chord("KeyW", "w", { meta: true, alt: true }) },
  { id: "paneResize", title: "Focus divider to resize with arrows", chord: chord("KeyR", "r", { meta: true, alt: true }) },
  { id: "paneLeft", title: "Move pane left", chord: chord("ArrowLeft", "ArrowLeft", { meta: true, alt: true }) },
  { id: "paneRight", title: "Move pane right", chord: chord("ArrowRight", "ArrowRight", { meta: true, alt: true }) },
  { id: "paneUp", title: "Move pane up", chord: chord("ArrowUp", "ArrowUp", { meta: true, alt: true }) },
  { id: "paneDown", title: "Move pane down", chord: chord("ArrowDown", "ArrowDown", { meta: true, alt: true }) },
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): Action => (
    { id: `screen${n}`, title: `Open project ${n}'s screen`, chord: chord(`Digit${n}`, `${n}`, { meta: true }) })),
  { id: "recall",title: "Recall last message", about: "In an empty message box.", chord: chord("ArrowUp", "ArrowUp") },
  { id: "back", title: "Back", chord: chord("BracketLeft", "[", { meta: true }) },
  { id: "forward", title: "Forward", chord: chord("BracketRight", "]", { meta: true }) },
  { id: "send", title: "Send", chord: chord("Enter", "Enter"), fixed: true },
  { id: "newline", title: "New line", chord: chord("Enter", "Enter", { shift: true }), fixed: true },
]

/** The actions this window can actually run, in the table's order. */
export const availableActions = (isDesktop: boolean) => ACTIONS.filter((a) => isDesktop || !a.desktopOnly)

const defaults = Object.fromEntries(ACTIONS.map((a) => [a.id, a.chord])) as Record<ActionId, Chord>
const listeners = new Set<() => void>()
const handlers = new Map<ActionId, Set<() => void>>()
let recording: ActionId | null = null
let cached: Record<ActionId, Chord> | null = null

const same = (a: Chord, b: Chord) => a.code === b.code && a.meta === b.meta && a.shift === b.shift && a.alt === b.alt

function read(): Partial<Record<ActionId, Chord>> {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}") } catch { return {} }
}

function write(next: Partial<Record<ActionId, Chord>>) {
  if (Object.keys(next).length) localStorage.setItem(KEY, JSON.stringify(next))
  else localStorage.removeItem(KEY)
  cached = null
  listeners.forEach((fn) => fn())
}

const tell = () => listeners.forEach((fn) => fn())

/** The binding in use for one action: a saved rebind, or the default. */
export function binding(id: ActionId): Chord {
  return read()[id] ?? defaults[id]
}

export function bindings(): Record<ActionId, Chord> {
  if (!cached) {
    const saved = read()
    cached = Object.fromEntries(ACTIONS.map((a) => [a.id, saved[a.id] ?? a.chord])) as Record<ActionId, Chord>
  }
  return cached
}

export function chordOf(e: KeyboardEvent): Chord {
  return { code: e.code, key: e.key, meta: e.metaKey || e.ctrlKey, shift: e.shiftKey, alt: e.altKey }
}

export function matches(e: KeyboardEvent, want: Chord) {
  const got = chordOf(e)
  return got.code === want.code && got.meta === want.meta && got.shift === want.shift && got.alt === want.alt
}

const NAMES: Record<string, string> = {
  Escape: "Esc", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Enter: "Enter", " ": "Space", BracketLeft: "[", BracketRight: "]", Slash: "/", Comma: ",", Equal: "+", Minus: "-",
}

/** How a binding is shown: ⌘⇧] on a Mac, Ctrl+Shift+] elsewhere. */
export function format(c: Chord) {
  const name = NAMES[c.code] ?? NAMES[c.key] ?? (/^(Key|Digit)/.test(c.code) ? c.code.replace(/^(Key|Digit)/, "") : c.key.length === 1 ? c.key.toUpperCase() : c.key)
  if (mac) return `${c.meta ? "⌘" : ""}${c.alt ? "⌥" : ""}${c.shift ? "⇧" : ""}${name}`
  return [c.meta && "Ctrl", c.alt && "Alt", c.shift && "Shift", name].filter(Boolean).join("+")
}

const MOD = new Set(["Meta", "Control", "Shift", "Alt"])

/** Why this chord cannot be used, or empty when it can. */
export function problem(id: ActionId, next: Chord): string {
  if (MOD.has(next.key) || next.code.startsWith("Meta") || next.code.startsWith("Control") || next.code.startsWith("Shift") || next.code.startsWith("Alt")) {
    return "Press a key with the modifiers you want."
  }
  const typing = !next.meta && !next.alt && next.key.length === 1
  if (typing) return "Use Command or Control, so typing still works."
  const clash = ACTIONS.find((a) => a.id !== id && same(binding(a.id), next))
  if (clash) return `Already used by ${clash.title}.`
  return ""
}

export function rebind(id: ActionId, next: Chord): string {
  const action = ACTIONS.find((a) => a.id === id)
  if (!action || action.fixed) return "This shortcut stays as it is."
  const why = problem(id, next)
  if (why) return why
  const saved = read()
  if (same(next, defaults[id])) delete saved[id]
  else saved[id] = next
  write(saved)
  return ""
}

export function reset(id?: ActionId) {
  if (!id) return write({})
  const saved = read()
  delete saved[id]
  write(saved)
}

export function isCustom(id: ActionId) {
  return !!read()[id]
}

export function setRecording(id: ActionId | null) {
  recording = id
  tell()
}

export const recordingNow = () => recording

export function listen(id: ActionId, fn: () => void) {
  let set = handlers.get(id)
  if (!set) handlers.set(id, (set = new Set()))
  set.add(fn)
  return () => { set!.delete(fn) }
}

export function fire(id: ActionId) {
  handlers.get(id)?.forEach((fn) => fn())
}

export function watch(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** Menus, dialogs and lists that Escape should close before a run is stopped. */
export function overlayOpen() {
  return !!document.querySelector([
    '[data-slot="dialog-content"][data-open]',
    '[data-slot="alert-dialog-content"][data-open]',
    '[data-slot="dropdown-menu-content"][data-open]',
    '[data-slot="dropdown-menu-sub-content"][data-open]',
    '[data-slot="select-content"][data-open]',
    '[data-slot="sheet-content"][data-open]',
    '[role="dialog"][data-open]',
    '[role="menu"][data-open]',
    '[role="listbox"][data-open]',
  ].join(","))
}

const closers: (() => void)[] = []

/** Registers something open that Escape closes before any run is stopped. Returns how to drop it. */
export function closeOnEscape(close: () => void) {
  const mine = () => close()
  closers.push(mine)
  return () => {
    const at = closers.indexOf(mine)
    if (at >= 0) closers.splice(at, 1)
  }
}

/** Closes the newest of them. False when nothing is open. */
export function closeTop() {
  const close = closers.at(-1)
  close?.()
  return !!close
}

export function useEscape(open: boolean, close: () => void) {
  const latest = useRef(close)
  useEffect(() => { latest.current = close }, [close])
  useEffect(() => (open ? closeOnEscape(() => latest.current()) : undefined), [open])
}

export function useBindings() {
  return useSyncExternalStore(watch, bindings, bindings)
}

export function useChord(id: ActionId) {
  return useBindings()[id]
}

export function useShortcut(id: ActionId, fn: () => void) {
  const latest = useRef(fn)
  useEffect(() => { latest.current = fn }, [fn])
  useEffect(() => listen(id, () => latest.current()), [id])
}
