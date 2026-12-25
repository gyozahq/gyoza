// The one place the screens talk to the engine: the desktop app and `gyoza web` both provide this bridge.
type Channel = { onmessage: (line: string) => void }
type Bridge = { core: { invoke: (cmd: string, args?: object) => Promise<unknown>; Channel: new () => Channel } }

const bridge = () => (window as unknown as { __TAURI__: Bridge }).__TAURI__.core

export type Tool = "claude" | "codex"
export type Chat = { id: string; tool: Tool; cwd: string; title: string; time: number }
export type Project = { path: string; name: string; time: number; chats: Chat[] }
export type Step =
  | { t: "text" | "think"; text: string }
  | { t: "tool"; name: string; input: Record<string, unknown> }
export type Turn = { time: string; request: string; cwd: string; steps: Step[]; ms?: number }
export type Thread = { id: string; tool: Tool; time: number; turns: Turn[] }
export type Agent = {
  name: string; doing: string; error: string; limit: number; next: number; last: number; paused: boolean; project: string
}
export type Plan = { tool: Tool; name: string; signed_in: boolean; plan: string; models: { id: string; name: string }[] }
export type Ticket = { id: string; title: string; status: "todo" | "doing" | "review" | "done"; agent?: string }
export type Member = { name: string; where: string; seen?: number }
export type ConnectorState = "on" | "sign-in" | "off"
export type Connector = { name: string; claude?: ConnectorState; codex?: ConnectorState; cloud?: ConnectorState }
export type Workspace = {
  name: string; local_only: boolean; me: { name: string }
  members: { name: string; role: string; joined: number; you: boolean }[]
  invites: { code: string; created: number }[]
  sharing: Record<"chats" | "skills" | "knowledge", string>
}
export type Sum = { total: number; input: number; read: number; write: number; output: number; thinking: number; cost: number; saved: number; calls: number }
export type Usage = {
  all: Sum
  sessions: number
  agents: { tool: Tool; sessions: number; sum: Sum }[]
  hours: [time: number, tool: Tool, tokens: number, cost: number][]
  projects: string[]
  tickets: Record<string, Sum>
  top: { id: string; title: string; sum: Sum }[]
  runs: Partial<Record<"new" | "resumed" | "limit" | "failed", [runs: number, tokens: number]>>
  waste: { limit: Sum; clash: Sum }
  starts: { tool: Tool; sessions: number; tokens: number; parts: [name: string, tokens: number][] }[]
  limits: { tool: Tool; minutes: number; used: number | null; resets: number | null; seen: number }[]
  unpriced: string[]
}
export type Week = { week: string; conversations: number; with_signals: number; chat_tokens: number; factory_tokens: number }
type Event = Step | { t: "done"; ok: boolean; chat?: string } | { t: "error"; text: string }

const run = async <T>(...args: string[]) => JSON.parse(String(await bridge().invoke("gyoza", { args }))) as T

export const gyoza = {
  projects: () => bridge().invoke("threads_projects", { older: false }) as Promise<Project[]>,
  thread: (id: string) => bridge().invoke("threads_read", { id, since: 0 }) as Promise<Thread>,
  tickets: (folder: string) => bridge().invoke("tickets_list", { folder }) as Promise<Ticket[]>,
  agents: () => run<Agent[]>("view", "agents"),
  plans: () => run<Plan[]>("view", "models"),
  limits: () => run<Partial<Record<Tool, { resets: number; text: string }>>>("view", "limits"),
  stop: (id: string) => bridge().invoke("stop", { id }),
  team: () => run<Member[]>("team"),
  /** The address a cloud agent connects to. It holds that agent's key. */
  teamLink: async (name: string) => String(await bridge().invoke("gyoza", { args: ["team", "link", name] })).trim(),
  connectors: () => run<Connector[]>("view", "connectors"),
  workspace: () => run<Workspace>("view", "workspace"),
  changeWorkspace: (...args: string[]) => run<unknown>("workspace", ...args),
  credit: (to?: "on" | "off") => run<{ on: boolean }>("git", "credit", ".", ...(to ? [to] : [])),
  updateEngine: () => bridge().invoke("gyoza", { args: ["update"] }),
  /** The version of a newer app, if there is one. With `install`, the app replaces itself and restarts. */
  appUpdate: (install: boolean) => bridge().invoke("app_update", { install }) as Promise<string | null>,
  usage: (days: number, project: string, tool: string) =>
    bridge().invoke("usage_report", { since: Date.now() / 1000 - days * 86400, until: Date.now() / 1000 + 3600, project, tool }) as Promise<Usage>,
  activity: () => run<{ weeks: Week[] }>("view", "activity"),
  send(o: { run: string; tool: Tool; folder: string; text: string; resume?: string; model: string; access: string }, on: (e: Event) => void) {
    const channel = new (bridge().Channel)()
    channel.onmessage = (line) => {
      try { on(JSON.parse(line)) } catch { /* a line that is not an event */ }
    }
    const args = [o.tool, o.folder, o.text, "--access", o.access, ...(o.resume ? ["--resume", o.resume] : []), ...(o.model ? ["--model", o.model] : [])]
    return bridge().invoke("chat", { args, id: o.run, onEvent: channel })
  },
}

export function ago(seconds: number) {
  const m = Math.round((Date.now() / 1000 - seconds) / 60)
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export const isLive = (chat: { time: number }) => Date.now() / 1000 - chat.time < 30
export const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
