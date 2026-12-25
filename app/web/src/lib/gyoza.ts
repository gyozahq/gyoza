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
export type AgentEntry = { at: number } & (
  | { kind: "person"; text: string; from?: string }
  | { kind: "lead"; status: "ok" | "failed"; note: string }
  | { kind: "worker"; title: string; status: "done" | "failed" | "waiting" | "sent back"; result: string; prompt?: string; seconds: number }
)
export type Agent = {
  name: string; doing: string; error: string; limit: number; next: number; last: number; paused: boolean; project: string
  goal: string; every: number; plan: "claude-code" | "codex"; model: string; good: number; closed: boolean
  workspace: string; log: AgentEntry[]; runs?: number; push?: boolean
}
export type Plan = { tool: Tool; name: string; signed_in: boolean; plan: string; models: { id: string; name: string }[] }
export type Ticket = { id: string; title: string; status: "todo" | "doing" | "review" | "done"; agent?: string }
type Event = Step | { t: "done"; ok: boolean; chat?: string } | { t: "error"; text: string }

const call = async (...args: string[]) => String(await bridge().invoke("gyoza", { args }))
const run = async <T>(...args: string[]) => JSON.parse(await call(...args)) as T

export const gyoza = {
  projects: () => bridge().invoke("threads_projects", { older: false }) as Promise<Project[]>,
  thread: (id: string) => bridge().invoke("threads_read", { id, since: 0 }) as Promise<Thread>,
  tickets: (folder: string) => bridge().invoke("tickets_list", { folder }) as Promise<Ticket[]>,
  agents: () => run<Agent[]>("view", "agents"),
  plans: () => run<Plan[]>("view", "models"),
  limits: () => run<Partial<Record<Tool, { resets: number; text: string }>>>("view", "limits"),
  stop: (id: string) => bridge().invoke("stop", { id }),
  send(o: { run: string; tool: Tool; folder: string; text: string; resume?: string; model: string; access: string }, on: (e: Event) => void) {
    const channel = new (bridge().Channel)()
    channel.onmessage = (line) => {
      try { on(JSON.parse(line)) } catch { /* a line that is not an event */ }
    }
    const args = [o.tool, o.folder, o.text, "--access", o.access, ...(o.resume ? ["--resume", o.resume] : []), ...(o.model ? ["--model", o.model] : [])]
    return bridge().invoke("chat", { args, id: o.run, onEvent: channel })
  },
  newAgent: (o: { name: string; goal: string; project: string; every: number; tool: Tool; model: string }) =>
    call("agent", "new", o.name, `--goal=${o.goal}`, `--project=${o.project}`, `--every=${o.every}`,
      `--plan=${o.tool === "codex" ? "codex" : "claude-code"}`, `--model=${o.model}`),
  agentTurn: (name: string) => call("agent", "turn", name),
  // "--" keeps a message that starts with a dash from being read as an option.
  agentSay: (name: string, text: string) => call("agent", "say", name, ...(text.startsWith("-") ? ["--"] : []), text),
  agentPause: (name: string, paused: boolean) => call("agent", paused ? "pause" : "resume", name),
  agentModel: (name: string, model: string) => call("agent", "model", name, model),
  agentRuns: (name: string, runs: number) => call("agent", "set", name, `--runs=${runs}`),
  agentPush: (name: string, push: boolean) => call("agent", "set", name, `--push=${push ? "on" : "off"}`),
  openFile: (folder: string, path: string, line?: string) => call("open", folder, path, ...(line ? [line] : [])),
}

export function ago(seconds: number) {
  const m = Math.round((Date.now() / 1000 - seconds) / 60)
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export const isLive = (chat: { time: number }) => Date.now() / 1000 - chat.time < 30
export const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
