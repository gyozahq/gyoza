// The one place the screens talk to the engine: the desktop app and `gyoza web` both provide this bridge.
type Channel = { onmessage: (line: string) => void }
type Bridge = {
  core: { invoke: (cmd: string, args?: object) => Promise<unknown>; Channel: new () => Channel }
  event?: { listen: (name: string, on: (e: { payload?: { paths?: string[] } }) => void) => Promise<() => void> } // desktop only
}

const tauri = () => (window as unknown as { __TAURI__: Bridge }).__TAURI__
const bridge = () => tauri().core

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
export type Plan = { tool: Tool; name: string; signed_in: boolean; plan: string; models: { id: string; name: string }[]; efforts: string[] }
export type Ticket = { id: string; title: string; status: "todo" | "doing" | "review" | "done"; agent?: string; copy?: string; model?: string }
export type Event =
  | Step
  | { t: "session"; id: string }
  | { t: "knowledge" | "setup" | "output" | "error"; text: string }
  | { t: "limit"; tool: Tool; text: string }
  | { t: "done"; ok: boolean; chat?: string; limit?: string }

const run = async <T>(...args: string[]) => JSON.parse(String(await bridge().invoke("gyoza", { args }))) as T

export const gyoza = {
  projects: () => bridge().invoke("threads_projects", { older: false }) as Promise<Project[]>,
  thread: (id: string) => bridge().invoke("threads_read", { id, since: 0 }) as Promise<Thread>,
  tickets: (folder: string) => bridge().invoke("tickets_list", { folder }) as Promise<Ticket[]>,
  agents: () => run<Agent[]>("view", "agents"),
  plans: () => run<Plan[]>("view", "models"),
  limits: () => run<Partial<Record<Tool, { resets: number; text: string }>>>("view", "limits"),
  /** What a new Claude thread loads that it can start without. */
  loads: () => run<{ rules: { files: number; kb: number } }>("view", "loads"),
  /** A snapshot of the folder's files; the id is empty outside a repo. */
  checkpoint: (folder: string) => run<{ id: string }>("git", "checkpoint", folder),
  rewind: (folder: string, id: string) => run<{ restored: number; removed: number }>("git", "rewind", folder, id),
  /** A separate copy of the repo on its own branch. */
  copy: (folder: string, name: string) => run<{ path: string; branch: string; base: string }>("git", "copy", folder, name),
  setTicket: (id: string, fields: Record<string, string>) => bridge().invoke("tickets_set", { id, fields }),
  endTicket: (id: string, o: { ok: boolean; tool: Tool; chat: string; limit: string }) =>
    run("tickets", "end", id, `ok=${o.ok ? 1 : ""}`, `agent=${o.tool}`, `chat=${o.chat}`, `limit=${o.limit}`),
  image: (path: string) => run<{ src: string }>("view", "image", path),
  /** Saves a PNG given as base64 and returns where it is. */
  saveImage: async (data: string) =>
    (JSON.parse(String(await bridge().invoke("gyoza", { args: ["attach-image"], input: data }))) as { path: string }).path,
  /** The system's file picker, or null in a browser, which cannot name files on the Mac. */
  pickFiles: () =>
    tauri().event
      ? (bridge().invoke("plugin:dialog|open", { options: { multiple: true } }) as Promise<string[] | string | null>).then((f) => [f ?? []].flat())
      : null,
  /** Files dropped on the desktop window. Returns how to stop listening. */
  onDrop(on: (paths: string[]) => void) {
    const listening = tauri().event?.listen("tauri://drag-drop", (e) => on(e.payload?.paths ?? []))
    return () => void listening?.then((off) => off())
  },
  async notify(title: string, body: string) {
    try {
      const allowed =
        (await bridge().invoke("plugin:notification|is_permission_granted")) ||
        (await bridge().invoke("plugin:notification|request_permission")) === "granted"
      if (allowed) await bridge().invoke("plugin:notification|notify", { options: { title, body } })
    } catch { /* a browser has no notifications here */ }
  },
  stop: (id: string) => bridge().invoke("stop", { id }),
  send(o: {
    run: string; tool: Tool; folder: string; text: string; resume: string; model: string; effort: string; access: string
    without: string[]; browser: boolean; files: string[]
  }, on: (e: Event) => void) {
    const channel = new (bridge().Channel)()
    channel.onmessage = (line) => {
      try { on(JSON.parse(line)) } catch { /* a line that is not an event */ }
    }
    const flag = (name: string, value: string) => (value ? [name, value] : [])
    const args = [
      o.tool, o.folder, o.text, "--access", o.access, ...flag("--resume", o.resume), ...flag("--model", o.model),
      ...flag("--effort", o.effort), ...flag("--without", o.without.join(",")), ...(o.browser ? ["--browser"] : []),
      ...o.files.flatMap((f) => ["--attach", f]),
    ]
    return bridge().invoke("chat", { args, id: o.run, onEvent: channel })
  },
}

export function ago(seconds: number) {
  const m = Math.round((Date.now() / 1000 - seconds) / 60)
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export const isLive = (chat: { time: number }) => Date.now() / 1000 - chat.time < 30
export const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
