import type { QueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { gyoza, isCopy, type Event, type Ticket, type Tool, type Turn } from "@/lib/gyoza"

export type Access = "plan" | "edit" | "full"
export type Settings = { tool: Tool; model: string; effort: string; access: Access; browser: boolean; own: boolean; without: string[] }
export type Message = Settings & { text: string; files: string[] }
export type SentTurn = Turn & { files?: string[]; notes?: string[] }
type State = {
  draft: string
  files: string[]
  settings: Partial<Settings>
  turns: SentTurn[] // sent from this window
  queue: Message[]
  run: string // the running message's id, empty when idle
  stopping: boolean
  error: string
  limit?: { tool: Tool; text: string; message: Message }
  plan?: Message // a finished read-only run that can now be carried out
  marks: { at: number; text: string; id: string; folder: string }[] // snapshots to rewind to
  tool?: Tool
  folder: string
  session: string // the agent's own id for the thread
  chat: string // the saved chat's id
  lastSent: string // the last message sent from this box, for Up in an empty box
}
type Entry = { state: State; listeners: Set<() => void>; queries?: QueryClient }

const EMPTY: State = { draft: "", files: [], settings: {}, turns: [], queue: [], run: "", stopping: false, error: "", marks: [], folder: "", session: "", chat: "", lastSent: "" }
const entries = new Map<string, Entry>() // kept while the app is open, so leaving a page loses nothing

function entry(key: string) {
  let e = entries.get(key)
  if (!e) entries.set(key, (e = { state: EMPTY, listeners: new Set() }))
  return e
}

function set(e: Entry, patch: Partial<State>) {
  e.state = { ...e.state, ...patch }
  e.listeners.forEach((l) => l())
}

export const update = (key: string, patch: Partial<State>) => set(entry(key), patch)

/** Adds to what is attached now, which may have changed since the caller last drew. */
export function addFiles(key: string, paths: string[]) {
  const e = entry(key)
  set(e, { files: [...new Set([...e.state.files, ...paths])] })
}

export function useThreadState(key: string) {
  const e = entry(key)
  return useSyncExternalStore(
    (on) => {
      e.listeners.add(on)
      return () => void e.listeners.delete(on)
    },
    () => e.state,
  )
}

/** A chat file's session id: Claude names the file after it, Codex ends the file name with it. */
export function sessionOf(id: string) {
  const stem = id.split("/").pop()!.replace(/\.jsonl$/, "")
  return id.startsWith("codex:") ? stem.slice(-36) : stem
}
export const threadKey = (id: string) => (id.startsWith("new:") ? id : sessionOf(id))

/** The model a ticket's runs use: its own if it is one of this agent's, else the default. */
export const ticketModel = (t: Ticket, tool: Tool) =>
  t.model && /^(claude|opus|sonnet|haiku|fable)/.test(t.model) === (tool === "claude") ? t.model : tool === "claude" ? "sonnet" : ""

export async function ticketIn(folder: string) {
  const all = (await gyoza.tickets("")).filter((t) => t.copy === folder)
  return all.find((t) => t.status !== "done") ?? all.at(-1)
}

/** The saved turns plus those sent from here that the chat file does not fully hold yet. */
export function merge(saved: Turn[], state: State): SentTurn[] {
  if (!state.turns.length) return saved
  const from = Date.parse(state.turns[0].time) - 2000
  const before = saved.filter((t) => Date.parse(t.time) < from)
  return !state.run && saved.length - before.length >= state.turns.length ? saved : [...before, ...state.turns]
}

/** The snapshot taken just before the message that started this turn. */
export const markFor = (turn: Turn, marks: State["marks"]) =>
  marks.findLast((m) => {
    const after = Date.parse(turn.time) - m.at
    return after > -2000 && after < 180_000 && turn.request.startsWith(m.text)
  })

/** Sends a message, or queues it behind the one running. */
export function send(key: string, message: Message, folder: string, queries: QueryClient) {
  const e = entry(key)
  e.queries = queries
  set(e, { queue: [...e.state.queue, message], folder: e.state.folder || folder })
  return drain(key)
}

/** Sends what is queued, oldest first. A plan's limit holds the rest, so nothing is lost. */
export async function drain(key: string) {
  const e = entry(key)
  while (!e.state.run && e.state.queue.length) {
    const [next, ...queue] = e.state.queue
    set(e, { queue })
    if (await turn(e, next)) return
  }
}

/** Stops this thread's run, or any run if this one is idle. */
export function stopAny(prefer?: string) {
  if (prefer && entry(prefer).state.run) return stop(prefer)
  for (const [key, e] of entries) if (e.state.run) return stop(key)
}

export function stop(key: string) {
  const e = entry(key)
  const run = e.state.run
  if (!run || e.state.stopping) return
  set(e, { stopping: true })
  // A click can arrive before the process is registered, so ask again until the run is over.
  const ask = () => {
    if (e.state.run !== run) return
    gyoza.stop(run).then(() => setTimeout(ask, 500), () => set(e, { stopping: false }))
  }
  ask()
}

/** Runs one message. Returns true when a plan's limit stopped it. */
async function turn(e: Entry, message: Message) {
  const { tool, model, effort, access, files, text } = message
  const run = crypto.randomUUID()
  const from = Date.now()
  let folder = e.state.folder
  let done: Extract<Event, { t: "done" }> | undefined
  let limited = false
  let ticket: Ticket | undefined
  const change = (f: (t: SentTurn) => SentTurn) => set(e, { turns: [...e.state.turns.slice(0, -1), f(e.state.turns.at(-1)!)] })
  const note = (words: string) => change((t) => ({ ...t, notes: [...(t.notes ?? []), words] }))
  const problem = (x: unknown) => note(`The ticket was not updated: ${x}`)
  const keepBrowser = (session: string) => {
    if (!session) return
    if (message.browser) localStorage.setItem(`browser:${session}`, "1")
    else localStorage.removeItem(`browser:${session}`)
  }

  set(e, {
    run, tool, stopping: false, error: "", limit: undefined, plan: undefined,
    turns: [...e.state.turns, { time: new Date(from).toISOString(), request: text, cwd: folder, steps: [], files }],
  })
  try {
    if (!e.state.session && message.own && !isCopy(folder)) {
      try {
        const copy = await gyoza.copy(folder, text.slice(0, 40))
        folder = copy.path
        set(e, { folder })
        note(`Working in its own copy on ${copy.branch}, from ${copy.base}`)
      } catch (x) {
        note(`${String(x).replace(/^Error: /, "")} Working in the folder itself.`)
      }
    }
    if (isCopy(folder)) {
      ticket = await ticketIn(folder).catch(() => undefined)
      if (ticket?.status === "done") ticket = undefined
      if (ticket) await gyoza.setTicket(ticket.id, { status: "doing", agent: tool, note: "" }).catch(problem)
    }
    const snapshot = await gyoza.checkpoint(folder).catch(() => ({ id: "" }))
    if (snapshot.id) set(e, { marks: [...e.state.marks, { at: from, text, id: snapshot.id, folder }] })

    const resume = e.state.session
    const without = resume ? [] : message.without
    keepBrowser(resume)
    if (!e.state.stopping) {
      await gyoza.send({ run, tool, folder, text, resume, model, effort, access, without, files, browser: message.browser }, (event) => {
        if (event.t === "text" || event.t === "think" || event.t === "tool") change((t) => ({ ...t, steps: [...t.steps, event] }))
        else if (event.t === "setup") note(event.text)
        else if (event.t === "knowledge") {
          if (event.text.startsWith("Updated")) note("Started with what Gyoza knows")
        } else if (event.t === "error") set(e, { error: event.text })
        else if (event.t === "limit") {
          limited = true
          set(e, { limit: { tool: event.tool, text: event.text, message } })
        } else if (event.t === "session" && event.id) {
          entries.set(event.id, e) // the thread is now findable from the lists
          set(e, { session: event.id })
          keepBrowser(event.id)
        } else if (event.t === "done") done = event
      })
    }
  } catch (x) {
    set(e, { error: String(x) })
  }

  const ms = Date.now() - from
  const ok = !!done && done.ok !== false
  change((t) => ({ ...t, ms }))
  if (ticket) await gyoza.endTicket(ticket.id, { ok, tool, chat: done?.chat ?? "", limit: done?.limit ?? "" }).catch(problem)
  set(e, { run: "", stopping: false, chat: done?.chat || e.state.chat, plan: ok && access === "plan" ? message : undefined })
  for (const name of ["projects", "limits", "thread", "tickets"]) void e.queries?.invalidateQueries({ queryKey: [name] })
  // Long runs only, and only when the person is not looking at this thread.
  if (ms > 15_000 && (!document.hasFocus() || !e.listeners.size)) {
    void gyoza.notify(`${tool === "codex" ? "Codex" : "Claude"} ${ok ? "finished" : "stopped"}`, `${folder.split("/").filter(Boolean).pop()}: ${text.slice(0, 90)}`)
  }
  return limited
}
