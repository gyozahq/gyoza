// The one place the screens talk to the engine: the desktop app and `gyoza web` both provide this bridge.
type Channel = { onmessage: (line: string) => void }
type Bridge = { core: { invoke: (cmd: string, args?: object) => Promise<unknown>; Channel: new () => Channel } }

const bridge = () => (window as unknown as { __TAURI__: Bridge }).__TAURI__.core

export type Tool = "claude" | "codex"
export type Chat = { id: string; tool: Tool; cwd: string; title: string; time: number; pinned?: boolean; archived?: boolean }
export type Project = { path: string; name: string; time: number; chats: Chat[]; synced?: boolean }
export type Step =
  | { t: "text" | "think"; text: string }
  | { t: "tool"; name: string; input: Record<string, unknown> }
export type Turn = { time: string; request: string; cwd: string; steps: Step[]; ms?: number }
export type Thread = { id: string; tool: Tool; time: number; turns: Turn[] }
export type Agent = {
  name: string; doing: string; error: string; limit: number; next: number; last: number; paused: boolean; project: string
  push?: boolean; log?: { kind: string; at: number; note?: string }[]
}
export type Plan = { tool: Tool; name: string; signed_in: boolean; plan: string; models: { id: string; name: string }[] }
export type Ticket = {
  id: string; title: string; body: string; project: string; status: "todo" | "doing" | "review" | "done"
  agent: string; model: string; copy: string; branch: string; chat: string; note: string; created: number; updated: number
}
export type Used = { total: number; cost: number }
export type Found = Chat & { snippet: string }
export type SharedChat = { id: string; tool: Tool; title: string; by?: string; at: number }
type Event = Step | { t: "done"; ok: boolean; chat?: string; limit?: string } | { t: "error"; text: string }
type Send = { run: string; tool: Tool; folder: string; text: string; resume?: string; model: string; access: string }
export type Changes = {
  git: boolean; branch: string; base: string; into: string; copy: boolean; remote: boolean; cut: boolean; diff: string
  files: { path: string; status: string; committed: boolean }[]
  commits: { id: string; title: string }[]
  conflicts: string[]
}
export type Script = { name: string; cmd: string }
type Output = { t: "out"; text: string } | { t: "done"; code: number; ms: number }

const text = (...args: string[]) => bridge().invoke("gyoza", { args })
const run = async <T>(...args: string[]) => JSON.parse(String(await text(...args))) as T

/** Whether a thread works in this folder as its own copy of a repo. */
export const isCopy = (folder: string) => folder.includes("/.gyoza/worktrees/")

const tickets = (folder: string) => bridge().invoke("tickets_list", { folder }) as Promise<Ticket[]>
const setTicket = (id: string, fields: Partial<Ticket>) => bridge().invoke("tickets_set", { id, fields }) as Promise<Ticket>

/** A command that prints one event per line while it runs. */
function stream<E>(command: "chat" | "exec", id: string, args: string[], on: (e: E) => void) {
  const channel = new (bridge().Channel)()
  channel.onmessage = (line) => {
    try { on(JSON.parse(line)) } catch { /* a line that is not an event */ }
  }
  return bridge().invoke(command, { args, id, onEvent: channel })
}

function chat(o: Send, on: (e: Event) => void) {
  const args = [o.tool, o.folder, o.text, "--access", o.access, ...(o.resume ? ["--resume", o.resume] : []), ...(o.model ? ["--model", o.model] : [])]
  return stream("chat", o.run, args, on)
}

/** Sends one message. In a ticket's copy of the repo the ticket follows the run: doing, then how it ended. */
async function send(o: Send, on: (e: Event) => void) {
  const ticket = isCopy(o.folder)
    ? await tickets("").then((all) => all.find((t) => t.copy === o.folder && t.status !== "done")).catch(() => undefined)
    : undefined
  if (!ticket) return chat(o, on)
  await setTicket(ticket.id, { status: "doing", agent: o.tool, note: "" }).catch(() => {})
  let done = { ok: false, chat: "", limit: "" }
  try {
    await chat(o, (e) => {
      if (e.t === "done") done = { ok: e.ok !== false, chat: e.chat ?? "", limit: e.limit ?? "" }
      on(e)
    })
  } finally {
    await text("tickets", "end", ticket.id, `ok=${done.ok ? 1 : ""}`, `agent=${o.tool}`, `chat=${done.chat}`, `limit=${done.limit}`).catch(() => {})
  }
}

export const gyoza = {
  projects: () => bridge().invoke("threads_projects", { older: false }) as Promise<Project[]>,
  allProjects: () => bridge().invoke("threads_projects", { older: true }) as Promise<Project[]>,
  addProject: (where: string) => run<{ path: string }>("project", "add", where),
  canPickFolder: () => "__TAURI_INTERNALS__" in window, // the folder picker is only in the desktop app
  pickFolder: () => bridge().invoke("plugin:dialog|open", { options: { directory: true } }) as Promise<string | null>,
  thread: (id: string) => bridge().invoke("threads_read", { id, since: 0 }) as Promise<Thread>,
  markThread: (id: string, mark: { title?: string; pinned?: boolean; archived?: boolean }) =>
    text("thread", id, ...Object.entries(mark).map(([k, v]) => `${k}=${v === true ? "on" : v || ""}`)),
  search: (query: string) => run<Found[]>("search", query),
  shared: () => run<{ chats?: SharedChat[] }>("view", "shared").then((r) => r.chats ?? []),
  used: () => {
    const until = Date.now() / 1000
    return bridge().invoke("usage_report", { since: until - 60 * 86400, until, project: "", tool: "" }) as
      Promise<{ chats: Record<string, Used>; tickets: Record<string, Used> }>
  },
  ownCopy: (folder: string, name: string) => run<{ path: string }>("git", "copy", folder, name),
  tickets,
  setTicket,
  addTicket: (folder: string, title: string) => bridge().invoke("tickets_add", { folder, title, body: "" }) as Promise<Ticket>,
  beginTicket: (id: string) => bridge().invoke("tickets_begin", { id }) as Promise<Ticket & { prompt: string }>,
  agents: () => run<Agent[]>("view", "agents"),
  addLead: (name: string, folder: string) => text("agent", "new", name, "--project", folder, "--every", "30"),
  agentTurn: (name: string) => text("agent", "turn", name),
  agentSay: (name: string, message: string) => text("agent", "say", name, message),
  agentPause: (name: string, paused: boolean) => text("agent", paused ? "pause" : "resume", name),
  agentPush: (name: string, push: boolean) => text("agent", "set", name, "--push", push ? "on" : "off"),
  waiting: () => run<{ kind: string }[]>("view", "waiting"),
  team: () => run<{ name: string; unread?: number }[]>("team"),
  appUpdate: (install: boolean) => bridge().invoke("app_update", { install }) as Promise<string | null>,
  updateEngine: () => text("update"),
  plans: () => run<Plan[]>("view", "models"),
  limits: () => run<Partial<Record<Tool, { resets: number; text: string }>>>("view", "limits"),
  stop: (id: string) => bridge().invoke("stop", { id }),
  send,
  changes: (folder: string) => run<Changes>("view", "changes", folder),
  undo: (folder: string, path: string) => run("git", "undo", folder, path),
  commit: (folder: string, message: string) => run("git", "commit", folder, message),
  pullRequest: (folder: string) => run<{ url: string }>("git", "pr", folder),
  merge: (folder: string) => run<{ into: string; conflicts: string[] }>("git", "merge", folder),
  update: (folder: string) => run<{ from: string; conflicts: string[] }>("git", "update", folder),
  openFile: (folder: string, path: string) => bridge().invoke("gyoza", { args: ["open", folder, path] }),
  scripts: (folder: string) => run<Script[]>("scripts", folder),
  exec: (id: string, folder: string, cmd: string, on: (e: Output) => void) => stream("exec", id, [folder, cmd], on),
}

export function ago(seconds: number) {
  const m = Math.round((Date.now() / 1000 - seconds) / 60)
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export const isLive = (chat: { time: number }) => Date.now() / 1000 - chat.time < 30
export const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
/** A thread's first message as a name, without the tags tools add to it. */
export const chatTitle = (title?: string) => (title ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || "Pasted text"
export const usedText = (u: Used) =>
  `${u.total >= 1e6 ? `${(u.total / 1e6).toFixed(1)}M` : `${Math.round(u.total / 1000)}k`} · $${u.cost.toFixed(2)}`
