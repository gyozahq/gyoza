import type { QueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { gyoza, type Event, type Step, type Tool } from "@/lib/gyoza"
import { place } from "@/lib/steps"

export type Asked = { id: number; text: string; about: string; steps: Step[]; error: string }
type State = { open: boolean; run: string; asked: Asked[]; session: string; tool: Tool; picked: string }

/** The one conversation with Gyoza itself. It stays while you move between pages. */
let state: State = { open: false, run: "", asked: [], session: "", tool: "claude", picked: "" }
const listeners = new Set<() => void>()
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const useAsk = () => useSyncExternalStore((on) => { listeners.add(on); return () => void listeners.delete(on) }, () => state)

/** Opens the box, with whatever text is selected on the page. */
export function openAsk() {
  const words = String(getSelection() ?? "").trim().slice(0, 2000)
  set({ open: true, picked: words || state.picked })
}
export const closeAsk = () => set({ open: false })
export const dropPicked = () => set({ picked: "" })
export const newAsk = () => { if (!state.run) set({ asked: [], session: "", picked: "" }) }
export const stopAsk = () => { if (state.run) void gyoza.stop(state.run) }

/** The app tool a step used, whichever agent made the call, and what it was given. */
export function called(step: Step): { tool: string; input: Record<string, unknown> } | undefined {
  if (step.t !== "tool") return
  if (step.input.server === "gyoza-app") return { tool: String(step.input.tool), input: (step.input.arguments ?? {}) as Record<string, unknown> }
  if (step.name.startsWith("mcp__gyoza-app__")) return { tool: step.name.slice("mcp__gyoza-app__".length), input: step.input }
}

/** Sends one message. `about` says what the person is looking at; `go` opens a page the answer names. */
export async function ask(text: string, o: { about: string; tool: Tool; queries: QueryClient; go: (page: string) => void }) {
  if (state.run) return
  const run = crypto.randomUUID()
  // A conversation stays with the agent it started with.
  const tool = state.session ? state.tool : o.tool
  const about = [`They are looking at: ${o.about}`, state.picked && `They selected this text:\n${state.picked}`].filter(Boolean).join("\n")
  set({ open: true, run, tool, picked: "", asked: [...state.asked, { id: Date.now(), text, about, steps: [], error: "" }] })
  const change = (f: (a: Asked) => Asked) => set({ asked: [...state.asked.slice(0, -1), f(state.asked.at(-1)!)] })
  const refresh = () => { for (const name of ["tickets", "agents", "projects"]) void o.queries.invalidateQueries({ queryKey: [name] }) }
  let failed = false
  const on = (e: Event) => {
    if (e.t === "text" || e.t === "think" || e.t === "tool" || e.t === "output") {
      change((a) => ({ ...a, steps: place([...a.steps], e) }))
      const use = e.t === "tool" ? called(e) : undefined
      if (use?.tool === "open_page") o.go(String(use.input.page ?? ""))
      if (e.t === "output") refresh()
    } else if (e.t === "session" && e.id) set({ session: e.id })
    else if (e.t === "error" || e.t === "limit") { failed = true; change((a) => ({ ...a, error: e.text })) }
    else if (e.t === "done" && !e.ok && !failed) change((a) => ({ ...a, error: "Stopped before it finished." }))
  }
  try {
    await gyoza.ask({ run, tool, text: `${about}\n\n${text}`, resume: state.session }, on)
  } catch (x) {
    change((a) => ({ ...a, error: a.error || String(x) }))
  }
  set({ run: "" })
  refresh()
}
