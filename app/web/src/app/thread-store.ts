import { forget } from "@/lib/handoff"
import type { QueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { accountBrowser, gyoza, isCopy, type Browser, type Event, type Project, type Prompt, type Ticket, type Tool, type Turn } from "@/lib/gyoza"
import { place } from "@/lib/steps"

export type Access = "inherit" | "ask" | "plan" | "edit" | "full"
export function accessFor(tool: Tool, access?: Access): Access {
  const picked = access ?? (localStorage.getItem("pick:access") as Access | null)
  if ((tool !== "claude" && picked === "inherit") || (tool === "grok" && picked === "ask")) return "edit"
  return picked ?? (tool === "claude" ? "inherit" : "edit")
}
export type Settings = { tool: Tool; model: string; effort: string; access: Access; browser: Browser; own: boolean; from: string; fromFolder?: string; without: string[]; off: string[]; handover?: string; title?: string }
export type Message = Settings & { text: string; files: string[] }
export type SentTurn = Turn & { files?: string[]; notes?: string[] }
type State = {
  draft: string
  files: string[]
  settings: Partial<Settings>
  turns: SentTurn[] // sent from this window
  queue: Message[]
  run: string // the running message's id, empty when idle
  prompts: Prompt[]
  stopping: boolean
  error: string
  limit?: { tool: Tool; text: string; message: Message }
  plan?: Message // a finished read-only run that can now be carried out
  marks: { at: number; text: string; id: string; folder: string; after?: string }[] // snapshots to rewind to
  tool?: Tool
  folder: string
  session: string // the agent's own id for the thread
  chat: string // the saved chat's id
  lastSent: string // the last message sent from this box, for Up in an empty box
  through?: string
  forkFrom: string // the thread this one is copied from, until the first message starts the new session
  lead?: boolean // a project's ongoing chat with its lead
}
type Entry = { keys: Set<string>; state: State; listeners: Set<() => void>; queries?: QueryClient }

const EMPTY: State = { prompts: [], draft: "", files: [], settings: {}, turns: [], queue: [], run: "", stopping: false, error: "", marks: [], folder: "", session: "", chat: "", lastSent: "", forkFrom: "" }
const entries = new Map<string, Entry>() // kept while the app is open, so leaving a page loses nothing

function readDraft(key: string) {
  try { return localStorage.getItem(`draft:${key}`) ?? "" } catch { return "" }
}

function writeDraft(key: string, draft: string) {
  try {
    if (draft) localStorage.setItem(`draft:${key}`, draft)
    else localStorage.removeItem(`draft:${key}`)
  } catch {}
}

function entry(key: string) {
  let e = entries.get(key)
  if (!e) {
    const keys = new Set([key])
    try { const first = localStorage.getItem(`draft-alias:${key}`); if (first) keys.add(first) } catch {}
    entries.set(key, (e = { keys, state: { ...EMPTY, draft: readDraft(key) }, listeners: new Set() }))
  }
  return e
}

function set(e: Entry, patch: Partial<State>) {
  if ("draft" in patch) e.keys.forEach((k) => writeDraft(k, patch.draft ?? ""))
  e.state = { ...e.state, ...patch }
  e.listeners.forEach((l) => l())
}

export const draftOf = (key: string) => entry(key).state.draft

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

/** A thread's browser choice: empty follows the person's Claude setting, old "1" meant On. */
export const readBrowser = (key: string): Browser => {
  const saved = localStorage.getItem(`browser:${key}`)
  return saved === "off" ? "off" : saved ? "on" : ""
}

/** A chat file's session id: Claude names the file after it, Codex ends the file name with it. */
export function sessionOf(id: string) {
  const stem = id.split("/").pop()!.replace(/\.jsonl$/, "")
  return id.startsWith("codex:") ? stem.slice(-36) : stem
}
export const threadKey = (id: string) => (id.startsWith("new:") ? id : sessionOf(id))

/** The thread in the focused pane, or the one in the address when no pane is focused. */
export function currentThreadId(pathname: string) {
  const active = document.querySelector<HTMLElement>("[data-pane][data-current]")
  if (active) pathname = active.dataset.path ?? ""
  const hit = pathname.match(/^\/thread\/(.+)$/)
  return hit ? decodeURIComponent(hit[1]) : ""
}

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
export function markFor(turn: Turn, marks: State["marks"], chat: string, folder: string) {
  const id = localStorage.getItem(`checkpoint:${chat}:${turn.time}:${folder}`)
  if (id) return { id, folder }
  return marks.findLast(m => Date.parse(turn.time) === m.at && turn.request === m.text && m.folder === folder)
}

/** Sends a message, or queues it behind the one running. */
export function send(key: string, message: Message, folder: string, queries: QueryClient) {
  const e = entry(key)
  e.queries = queries
  if (accountBrowser && (e.state.run || localStorage.getItem(`account-send:${key}`))) return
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

export function resolvePrompt(key: string, id: string) {
  const e = entry(key)
  set(e, { prompts: e.state.prompts.filter(p => p.id !== id) })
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
  const { tool, model, effort, access, files, text, title } = message
  const run = crypto.randomUUID()
  const retained = !!accountBrowser && !!e.state.session
  const keys = [...e.keys]
  const clearAttempt = () => keys.forEach((key) => localStorage.removeItem(`account-send:${key}`))
  const from = Date.now()
  let folder = e.state.folder
  let done: Extract<Event, { t: "done" }> | undefined
  let partial = ""
  let limited = false
  let ticket: Ticket | undefined
  const change = (f: (t: SentTurn) => SentTurn) => set(e, { turns: [...e.state.turns.slice(0, -1), f(e.state.turns.at(-1)!)] })
  const note = (words: string) => change((t) => ({ ...t, notes: [...(t.notes ?? []), words] }))
  const problem = (x: unknown) => note(`The ticket was not updated: ${x}`)
  const keepBrowser = (session: string) => {
    if (!session) return
    if (message.browser) localStorage.setItem(`browser:${session}`, message.browser)
    else localStorage.removeItem(`browser:${session}`)
  }

  set(e, {
    run, tool, settings: message, stopping: false, error: "", limit: undefined, plan: undefined,
    turns: [...e.state.turns, { time: new Date(from).toISOString(), request: text, cwd: folder, steps: [], files }],
  })
  if (retained) keys.forEach((key) => localStorage.setItem(`account-send:${key}`, run))
  try {
    if (!e.state.session && message.own && folder && !e.state.lead && !isCopy(folder)) {
      try {
        const copy = await gyoza.copy(folder, text.slice(0, 40), message.from)
        folder = copy.path
        set(e, { folder })
        note(`Working in its own copy on ${copy.branch}, from ${copy.base}`)
        if (copy.setup) note(copy.setup)
      } catch (x) {
        const why = String(x).replace(/^Error: /, "")
        note(why)
        set(e, { error: why, run: "", stopping: false })
        return false
      }
    }
    if (isCopy(folder)) {
      ticket = await ticketIn(folder).catch(() => undefined)
      if (ticket?.status === "done") ticket = undefined
      if (ticket) await gyoza.setTicket(ticket.id, { status: "doing", agent: tool, note: "" }).catch(problem)
    }
    const snapshot = e.state.lead || !folder ? { id: "" } : await gyoza.checkpoint(folder).catch(() => ({ id: "" }))
    if (snapshot.id) set(e, { marks: [...e.state.marks, { at: from, text, id: snapshot.id, folder }] })

    const resume = e.state.session
    const fork = !!e.state.forkFrom && resume === sessionOf(e.state.forkFrom)
    const without = resume && !fork ? [] : message.without
    keepBrowser(resume)
    if (!e.state.stopping) {
      await gyoza.send({ run, tool, folder, text, resume, model, effort, access, without, files, browser: message.browser, fork, through: fork ? e.state.through : undefined, lead: e.state.lead, main: !e.state.lead && !isCopy(folder), off: message.off ?? [], handover: message.handover, title }, (event) => {
        if (event.t === "question" || event.t === "approval") set(e, { prompts: [...e.state.prompts, event] })
        else if (event.t === "resolved") set(e, { prompts: e.state.prompts.filter(p => p.id !== event.id) })
        else if (event.t === "steered") note("You: " + event.text)
        else if (event.t === "delta") {
          change(t => {
            const steps = partial ? t.steps.slice(0, -1) : [...t.steps]
            partial += event.text
            return { ...t, steps: [...steps, { t: "text", text: partial }] }
          })
        }
        else if (event.t === "text" || event.t === "think" || event.t === "tool" || event.t === "output") {
          const complete = partial && event.t === "text" && !event.parent_tool_use_id
          change((t) => ({ ...t, steps: place(complete ? t.steps.slice(0, -1) : [...t.steps], event) }))
          if (complete || (event.t === "tool" && !event.parent_tool_use_id)) partial = ""
          if (e.state.lead && event.t === "output") void e.queries?.invalidateQueries({ queryKey: ["tickets"] })
        }
        else if (event.t === "usage") change((t) => ({ ...t, tokens: event.tokens }))
        else if (event.t === "setup") note(event.text)
        else if (event.t === "knowledge") {
          if (event.text.startsWith("Updated")) note("Started with what Gyoza knows")
        } else if (event.t === "error") set(e, { error: event.text })
        else if (event.t === "limit") {
          limited = true
          set(e, { limit: { tool: event.tool, text: event.text, message } })
        } else if (event.t === "session" && event.id) {
          entries.set(event.id, e) // the thread is now findable from the lists
          // Its draft is found again under its saved id after a reload, and cleared under both.
          e.keys.forEach((k) => { if (k !== event.id) try { localStorage.setItem(`draft-alias:${event.id}`, k) } catch {} })
          e.keys.add(event.id)
          writeDraft(event.id, e.state.draft)
          set(e, { session: event.id })
          keepBrowser(event.id)
        } else if (event.t === "done") {
          done = event
          const chat = event.chat
          if (chat) {
            const state = event.limit ? "waiting" : event.ok ? "done" : "failed"
            e.queries?.setQueryData<Project[]>(["projects"], (all) => all?.map((p) => ({
              ...p, chats: p.chats.map((c) => (c.id === chat ? { ...c, state } : c)),
            })))
          }
        }
      })
    }
  } catch (x) {
    set(e, { error: String(x) })
    if (retained && /^(control_required|approval_required|signed_out|revalidation_required|csrf)/.test(String(x))) clearAttempt()
  }

  const ms = Date.now() - from
  const ok = !!done && done.ok !== false
  if (retained && done) {
    clearAttempt()
    if (ok && e.state.draft.trim() === text) set(e, { draft: "", files: [], lastSent: text })
  }
  if (ok && message.handover) forget(message.handover, tool)
  change((t) => ({ ...t, ms, tokens: done?.tokens ?? t.tokens, usd: done?.value_usd ?? t.usd }))
  set(e, { run: "", prompts: [], stopping: false, chat: done?.chat || e.state.chat, plan: ok && access === "plan" ? message : undefined })
  const mark = e.state.marks.at(-1)
  if (mark?.at === from) {
    if (done?.chat) {
      const saved = await gyoza.thread(done.chat).catch(() => undefined)
      const sent = saved?.turns.find(t => Date.parse(t.time) >= from && t.request.startsWith(text))
      if (sent) {
        try { localStorage.setItem(`checkpoint:${done.chat}:${sent.time}:${folder}`, mark.id) }
        catch { note("The checkpoint could not be saved for reopening.") }
      }
    }
    const after = await gyoza.checkpoint(folder).catch(() => undefined)
    if (after?.id) set(e, { marks: e.state.marks.map((m) => (m.id === mark.id ? { ...m, after: after.id } : m)) })
  }
  if (ticket) await gyoza.endTicket(ticket.id, { ok, tool, access, chat: done?.chat ?? "", limit: done?.limit ?? "" }).catch(problem)
  for (const name of ["projects", "limits", "thread", "tickets", "agents", "used"]) void e.queries?.invalidateQueries({ queryKey: [name] })
  return limited
}

/** How many messages this window is running now. */
export function runningHere() {
  let n = 0
  for (const e of entries.values()) if (e.state.run) n += 1
  return n
}
