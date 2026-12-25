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
export type KnowledgeFile = { path: string; status: "production" | "untested"; content: string }
export type Level = {
  scope: string; label: string; files: KnowledgeFile[]
  memory: {
    profile: { preferences?: string[] }
    facts: { content: string }[]
    episodes: { situation: string; tried: string; outcome: string }[]
    notes: { text: string; evidence?: string[] }[]
  }
}
export type Change = {
  at: number; kind: "saved" | "proposed" | "deleted" | "remembered"; item: string; scope: string; reason?: string; evidence?: string[]
}
export type Learning = {
  changes: Change[]
  noticed: { chat: string; at: number; count: number; first: string }[]
  runs: { kind: "daytime" | "nightly"; when: string; last: string }[]
}
export type Waiting = {
  scope: string; kind: "test" | "untested" | "live"; files: string[]; cases?: number; tokens?: number; unjudged?: string
}
type Event = Step | { t: "done"; ok: boolean; chat?: string } | { t: "error"; text: string }

const say = async (...args: string[]) => String(await bridge().invoke("gyoza", { args })).trim()
const run = async <T>(...args: string[]) => JSON.parse(await say(...args)) as T

export const gyoza = {
  projects: () => bridge().invoke("threads_projects", { older: false }) as Promise<Project[]>,
  thread: (id: string) => bridge().invoke("threads_read", { id, since: 0 }) as Promise<Thread>,
  tickets: (folder: string) => bridge().invoke("tickets_list", { folder }) as Promise<Ticket[]>,
  agents: () => run<Agent[]>("view", "agents"),
  plans: () => run<Plan[]>("view", "models"),
  limits: () => run<Partial<Record<Tool, { resets: number; text: string }>>>("view", "limits"),
  levels: () => run<Level[]>("view", "knowledge"),
  learning: () => run<Learning>("view", "curator"),
  waiting: () => run<Waiting[]>("view", "waiting"),
  approve: (w: Waiting) => say("approve", w.kind === "test" ? "test" : "live", w.scope),
  drop: (scope: string, path: string) => say("drop", "--scope", scope, "--path", path),
  remember: (text: string) => run<{ text: string }>("teach", "remember", text),
  wrong: (text: string, where: string) => run<{ text: string }>("teach", "wrong", text, where),
  exportKnowledge: () => run<{ path: string }>("export"),
  reveal: (path: string) => say("export", "--reveal", path),
  stop: (id: string) => bridge().invoke("stop", { id }),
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
