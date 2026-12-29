// The one place the screens talk to the engine: the desktop app and `gyoza web` both provide this bridge.
import type { Ledger, Risk } from "./risk.ts"
import type { TemplateCatalog, TemplateInstall, TemplateSettings } from "./templates.ts"

type Channel = { onmessage: (line: string) => void }
type Bridge = {
  core: { invoke: (cmd: string, args?: object) => Promise<unknown>; Channel: new () => Channel }
  event?: { listen: (name: string, on: (e: { payload?: unknown }) => void) => Promise<() => void> } // desktop only
}

const tauri = () => (window as unknown as { __TAURI__: Bridge }).__TAURI__
const bridge = () => tauri().core
export const desktop = "__TAURI_INTERNALS__" in window
export type BrowserAccess = {
  state: "ok" | "grace" | "offline" | "closed"; grant: "" | "view" | "control"; ask?: "control";
  host?: string; account?: string; label?: string; until?: number; resume?: string;
}
export const accountBrowser = (window as Window & { __GYOZA_ACCOUNT__?: BrowserAccess }).__GYOZA_ACCOUNT__
export type AccountLink = {
  directory: string; linked: boolean; relay: boolean; relay_ready: boolean; direct: boolean; account: string; name: string;
  code: string; verify: string; interval: number; reached: number; error: string;
  resume?: { thread: string; at: number; accepted?: boolean };
  browsers: { id: string; label: string; grant: "" | "view" | "control"; ask: "" | "view" | "control"; seen: number }[];
}

export type Tool = "claude" | "codex" | "grok"
export type Checkpoint = { goal: string; decisions: string[]; files: string[]; next: string[]; turns: number; at: number; saved: boolean }
export type StartState = { seen: boolean; skipped: boolean }
export type Editor = "vscode" | "cursor" | "zed" | "xcode" | "default"
export type Browser = "" | "on" | "off"
export type ChatState = "live" | "done" | "failed" | "waiting"
export type Chat = { id: string; tool: Tool; cwd: string; title: string; time: number; state?: ChatState; pinned?: boolean; archived?: boolean; project?: string; handedFrom?: string; handedTo?: string }
export type MovePeer = { id: string; name: string; online?: boolean }
export type MovePreview = { host: string; label: string; base: string; summary: string; diff: string; files: string[]; not_sent: string[]; confirm: string }
export type MoveResult = { host: string; tool: "claude" | "codex"; session: string; reply: string; ok: boolean; limited: boolean; returned_at: number; changes: string; patch_path?: string }
export type ThreadMove = {
  id: string; state: "pending" | "away" | "receiving" | "returned" | "cancelled"; host: string; label: string
  result?: MoveResult; host_state?: "accepted" | "running"
}
export type Project = { path: string; name: string; time: number; chats: Chat[]; synced?: boolean }
export type Step =
  | { t: "text" | "think" | "setup"; text: string; parent_tool_use_id?: string }
  | { t: "tool"; name: string; input: Record<string, unknown>; patch?: string[]; id?: string; parent_tool_use_id?: string
      out?: string; error?: boolean; steps?: Step[]; connector?: string }
export type TokenCounts = { input: number; cache_write: number; cache_read: number; output: number }
export type TokenUse = {
  input?: number; cache_write?: number; cache_read?: number; output?: number
  in?: number; cached?: number; out?: number
  context?: number; hit?: number; window?: number; model?: string
  by_model?: Record<string, Partial<TokenCounts>>
}
export type Turn = { through?: string; time: string; request: string; cwd: string; steps: Step[]; tokens?: TokenUse; usd?: number; ms?: number }
export type Thread = { id: string; tool: Tool; time: number; turns: Turn[]; same?: boolean; handedFrom?: string; handedTo?: string }
/** What an unattended run did, from `report.py`. Each list keeps the first 20; `counts` has the full numbers. */
export type RunReport = {
  commands: string[]; files: string[]; network: string[]; refused: string[]; tools: Record<string, number>
  cost: number | null; counts?: { commands: number; files: number; network: number; refused: number }
}
export type AgentEntry = { at: number } & (
  | { kind: "person"; text: string; from?: string }
  | ({ kind: "report" } & RunReport)
  | { kind: "lead"; status: "ok" | "failed"; note: string }
  | { kind: "worker"; title: string; status: "done" | "failed" | "blocked" | "waiting" | "sent back" | "running"; result: string; prompt?: string; seconds: number; ticket?: string }
)
export type TriggerKind = "ci" | "webhook" | "daily"
export type TriggerAction = "turn" | "ticket"
export type Trigger = {
  on: boolean; action?: TriggerAction; repo?: string; branch?: string; token?: string; at?: string; last?: string
}
export type Agent = {
  name: string; doing: string; error: string; limit: number; next: number; last: number; paused: boolean; project: string
  goal: string; every: number; plan: "claude-code" | "codex" | "grok"; model: string; good: number; closed: boolean
  workspace: string; log: AgentEntry[]; runs?: number; push?: boolean; connectors?: string[]
  wip?: number; light?: boolean; ledger?: Ledger // a lead's work-in-progress cap, light review and review outcomes
  triggers?: Partial<Record<TriggerKind, Trigger>>
  lead?: boolean; created?: number; auto?: boolean
  gallery?: string
  chat?: string; session?: string; tool?: Tool // the ongoing chat of a project's lead
  budget?: Budget | null
}
export type PlanModel = { id: string; name: string; aliases?: string[]; older?: boolean; efforts?: string[] }
export type Provider = { id: string; name: string; base_url: string; env_key: string; models: string[] }
export type Plan = { tool: Tool; name: string; installed: boolean; signed_in: boolean; plan: string; models: PlanModel[]; efforts: string[] }
export type Account = { name: string; who: string; state: "ready" | "limited" | "signed out"; resets: number; current: boolean }
export type TicketThread = { agent: string; session?: string; chat: string }
export type Ticket = {
  session?: string
  id: string; title: string; body: string; project: string; status: "todo" | "doing" | "review" | "done"
  agent: string; model: string; copy: string; branch: string; chat: string; note: string; created: number; updated: number
  threads?: Record<string, { session?: string; chat?: string } | { session?: string; chat?: string }[]>
  history?: TicketThread[]
  who?: string // the person it is given to
  picture?: string // the app doing what the ticket asked, saved by its last review
  pictures?: string[] // screenshots the ticket's runs took
  review?: string // what the last review asked to fix
  review_answered?: boolean // a run has fixed it since
  from?: string // the teammate it came from, if it was not added on this Mac
  runs?: { ms?: number; in?: number; out?: number; usd?: number }[]
  budget?: Budget // a ceiling the person set; reaching it stops the run
  risk?: Risk // the finished change's risk tier
  report?: RunReport & { at: number; agent: string; ok: boolean } // what the last unattended run did
}
/** A ceiling in tokens or list-price dollars on one ticket or agent. */
export type Budget = { tokens?: number; usd?: number; from?: number }
export type Spent = { tokens: number; usd: number }
/** A message or ticket held until its plan resets. */
export type Later = { id: string; kind: "chat" | "ticket"; tool: Tool; folder: string; text: string; ticket: string; resets: number; added: number }
export type People = { on: boolean; me: string; remote: boolean; people: string[] }
export type Loads = { agents: string[]; when: "always" | "needed" | "mixed"; always?: string; needed?: string }
export type KnowledgeFile = {
  path: string; status: "production" | "untested"; content: string; about?: string
  lines?: number; loads?: Loads; chats?: string[]
}
export type MemoryFile = { path: string; lines: number; content: string; loads: Loads }
export type Level = {
  scope: string; label: string; files: KnowledgeFile[]
  memory: {
    profile: { preferences?: string[]; context?: string[] }
    facts: { id?: string; content: string; evidence?: string[] }[]
    episodes: { id?: string; situation: string; tried: string; outcome: string; evidence?: string[] }[]
    notes: { id?: string; text: string; by?: string; at?: string; evidence?: string[] }[]
  }
  memory_file?: MemoryFile
}
export type Places = { person: string; teams: string[]; places: { scope: string; yes: boolean; nobody: boolean; people: number }[] }
export type Change = {
  at: number; kind: "saved" | "proposed" | "deleted" | "remembered"; item: string; scope: string; reason?: string; evidence?: string[]
  before?: string | null; after?: string | null; kept?: string[]
}
export type Learning = {
  changes: Change[]
  noticed: { chat: string; at: number; count: number; first: string }[]
  runs: { kind: "daytime" | "nightly"; when: string; last: string }[]
}
export type TextChange = { path: string; before: string; after: string }
export type Waiting = {
  scope: string; kind: "test" | "untested" | "live"; files: string[]; cases?: number; tokens?: number; unjudged?: string
  changes?: TextChange[]
}
export type Used = { total: number; cost: number }
export type Found = Chat & { snippet: string }
export type SharedChat = { id: string; with?: string; title: string; by?: string; at: number }
export type Member = { name: string; where: string; seen?: number; unread?: number; unread_from?: Record<string, number>; wakes?: boolean; history?: boolean }
/** Each step a cloud agent needs, checked now: the team server, its public address, the link, and the agent's own visit. */
export type TeamCheck = { name: string; server: boolean; address: string; public: boolean; linked: boolean; seen: number; wakes: boolean; history: boolean }
export type TeamMessage = {
  id: string; at: number; from: string; to: string; text: string; status: "working" | "unread" | "replied" | ""
  reply_to?: string; remote?: boolean; visibility?: string; origin_thread?: string; failed?: boolean; root?: string
  from_person?: string; to_person?: string; from_member?: string; to_member?: string
}
export type DeviceList = { on: boolean; address: string; https?: boolean; warning?: string; devices: { id: string; name: string; added: number; seen: number }[] }
export type PushInfo = { key: string; subscribed: boolean; https: boolean }
export type PushSubscriptionBody = { endpoint: string; keys: { p256dh: string; auth: string } }
export type ConnectorState = "on" | "sign-in" | "off" | "failed"
export type Connector = {
  name: string; claude?: ConnectorState; codex?: ConnectorState; cloud?: ConnectorState; claude_name?: string; codex_name?: string
  claude_source?: string; codex_source?: string; claude_readonly?: boolean; codex_readonly?: boolean
}
export type Workspace = {
  name: string; me: { name: string }
  space: string; synced: number; messages: boolean // the team's repo and message opt-in, empty while on this computer only
  members: { name: string; role: string; joined: number; you: boolean; person?: string; messages?: boolean }[]
}
export type Sum = { total: number; input: number; read: number; write: number; output: number; thinking: number; cost: number; saved: number; calls: number }
export type PlanLimit = { tool: Tool; minutes: number; used: number | null; resets: number | null; seen: number }
export type Usage = {
  all: Sum
  sessions: number
  agents: { tool: Tool; sessions: number; sum: Sum }[]
  hours: [time: number, tool: Tool, tokens: number, cost: number][]
  projects: string[]
  byAgent: Record<string, Sum>
  tickets: Record<string, Sum>
  top: { id: string; title: string; sum: Sum }[]
  runs: Partial<Record<"new" | "resumed" | "limit" | "failed", [runs: number, tokens: number]>>
  waste: { limit: Sum; clash: Sum }
  starts: { tool: Tool; sessions: number; tokens: number; parts: [name: string, tokens: number][] }[]
  limits: PlanLimit[]
  unpriced: string[]
}
export type Week = { week: string; conversations: number; with_signals: number; chat_tokens: number; factory_tokens: number }
export type PromptQuestion = { id: string; text: string; options: { label: string; description?: string }[]; multi: boolean; secret: boolean }
export type Prompt = { t: "approval"; id: string; name: string; text: string } | { t: "question"; id: string; questions: PromptQuestion[] }
export type LivePrompt = Prompt & {
  token: string; folder: string; tool?: Tool; session?: string; chat?: string; at?: number
}
export type Event =
  | Prompt
  | { t: "delta" | "steered"; text: string }
  | { t: "resolved"; id: string }
  | Step
  | { t: "session"; id: string }
  | { t: "knowledge" | "setup" | "error"; text: string }
  | { t: "output"; text: string; id?: string; error?: boolean; parent_tool_use_id?: string }
  | { t: "limit"; tool: Tool; text: string }
  | { t: "usage"; tokens: TokenUse }
  | { t: "done"; ok: boolean; chat?: string; limit?: string; tokens?: TokenUse; value_usd?: number | null; model?: string }
export type Heard = { t: "words" | "problem"; text: string } | { t: "end" }
export type FileChange = { path: string; status: string; committed: boolean; from?: string }
export type Commit = { id: string; title: string; author: string; time: number }
export type Changes = {
  git: boolean; branch: string; base: string; into: string; copy: boolean; remote: boolean; cut: boolean
  diff: string; pending: string; version: string
  files: FileChange[]
  commits: Commit[]
  history?: Commit[]
  ahead: number; behind: number
  conflicts: string[]
}
export type PullCheck = { name: string; state: string; url?: string }
export type PullRequest = {
  folder: string; project: string; repo: string; number: number; title: string; body: string; url: string
  state: string; draft: boolean; branch: string; base: string; sha: string
  additions: number; deletions: number; created: number; updated: number; merged: number
  mergeable: string; merge_state: string; review_decision: string
  checks: PullCheck[]; checks_state: "passing" | "failing" | "pending" | "none"
  group: "ready" | "attention" | "draft" | "merged"
  ticket: string; thread: string; watching: boolean
  risk?: Risk
}
export type PullDetail = PullRequest & {
  diff: string; comments: { text: string; url: string }[]; merge_methods: string[]
}
export type Script = { name: string; cmd: string }
export type SetupFile = { name: string; folder: string; path: string; shown: string }
export type SetupHook = SetupFile & { event: string; matcher: string; file: string }
export type SetupSide = { instructions: SetupFile[]; skills: SetupFile[]; subagents: SetupFile[]; hooks: SetupHook[] }
export type AgentFiles = { claude: SetupSide; codex: SetupSide }
type Output = { t: "out"; text: string } | { t: "done"; code: number; ms: number }
/** A sign-in's address and one-time code, as the tool's own login prints them. */
export type SignIn = { t: "signin"; url?: string; code?: string }
/** A thread's own copy of a repo. One that can't be read carries only its path and the error. */
export type Copy = { path: string } & (
  | { error: string }
  | { error?: undefined; branch: string; size: number; files: string[]; commits: string[]; tickets: string[]; threads: string[]; running: boolean }
)

/** A vault name and where it applies: `all` or one project folder. Values never leave the engine. */
export type VaultName = { name: string; scope: string }
export type Vault = { keychain: boolean; names: VaultName[] }

export type Recurring = {
  on: boolean; key: boolean; days: number
  rows: { key: string; label: string; project: string; runs: number; filed: string
    examples: { chat: string; title: string; ticket: string; at: number; turn: number | null; step: number | null; quote: string }[] }[]
}

const text = async (...args: string[]) => String(await bridge().invoke("gyoza", { args })).trim()
const run = async <T>(...args: string[]) => JSON.parse(await text(...args)) as T
const moveInput = async <T>(op: "preview" | "out", thread: string, host: string, label: string, task: string, confirm?: string) =>
  JSON.parse(String(await bridge().invoke("gyoza", {
    args: ["move", op, thread, host, label], input: JSON.stringify({ task, confirm }),
  }))) as T
const usageReport = <T,>(since: number, until: number, project: string, tool: string): Promise<T> =>
  desktop
    ? (bridge().invoke("usage_report", { since, until, project, tool }) as Promise<T>)
    : run<T>("view", "usage", String(since), String(until), project, tool)

/** Push calls go to the device server directly, with this paired device's key. */
async function pushCall<T>(body: object): Promise<T> {
  const r = await fetch("/push", { method: "POST", headers: { "X-Gyoza-Token": localStorage.getItem("gyoza-device") || "" }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error((await r.text()).trim() || `Push failed (${r.status})`)
  return r.json() as Promise<T>
}

/** Whether a thread works in this folder as its own copy of a repo. */
export const isCopy = (folder: string) => folder.includes("/.gyoza/worktrees/")

const tickets = (folder: string) => bridge().invoke("tickets_list", { folder }) as Promise<Ticket[]>
const setTicket = (id: string, fields: Partial<Ticket>) => bridge().invoke("tickets_set", { id, fields }) as Promise<Ticket>

/** A command that prints one event per line while it runs. */
function stream<E>(command: "chat" | "exec" | "connect", id: string, args: string[], on: (e: E) => void) {
  const channel = new (bridge().Channel)()
  channel.onmessage = (line) => {
    try { on(JSON.parse(line)) } catch { /* a line that is not an event */ }
  }
  return bridge().invoke(command, { args, id, onEvent: channel })
}

export const gyoza = {
  movePeers: () => run<{ peers: MovePeer[]; available: boolean }>("move", "peers"),
  threadMoves: (thread: string) => run<ThreadMove[]>("move", "list", thread),
  previewMove: (thread: string, host: string, label: string, task: string) =>
    moveInput<MovePreview>("preview", thread, host, label, task),
  moveThread: (thread: string, host: string, label: string, task: string, confirm: string) =>
    moveInput<ThreadMove>("out", thread, host, label, task, confirm),
  returnThread: (move: string) => run<ThreadMove>("move", "back", move),
  /** Resolves when the engine is ready; the first open unpacks it and reports percent done. */
  engineOpen(on: (percent: number) => void) {
    const channel = new (bridge().Channel)()
    channel.onmessage = (p) => on(Number(p))
    return bridge().invoke("engine_open", { onEvent: channel }) as Promise<void>
  },
  learningState: () => run<{ on: boolean; local: boolean }>("view", "learning"),
  /** With no key, what Gyoza learns stays on this Mac. */
  turnOnLearning: async (email = "", key = "", endpoint = "") =>
    JSON.parse(String(await bridge().invoke("gyoza", { args: ["learning", "on"], input: JSON.stringify({ email, key, endpoint }) }))) as { failed: string[] },
  /** Stops learning's scheduled runs and removes its settings from kf.toml. */
  turnOffLearning: () => text("learning", "off"),
  /** Tints the Mac window's glass; null follows the system. */
  windowTheme: (theme: "light" | "dark" | null) => (window as unknown as { __TAURI__: { window: { getCurrentWindow: () => { setTheme: (t: string | null) => Promise<void> } } } }).__TAURI__.window.getCurrentWindow().setTheme(theme),
  /** The project a first message is about, or an empty path. */
  pickProject: (message: string) => run<{ path: string }>("view", "pick-project", message).then((r) => r.path),
  projects: () => bridge().invoke("threads_projects", { older: false }) as Promise<Project[]>,
  allProjects: () => bridge().invoke("threads_projects", { older: true }) as Promise<Project[]>,
  checkProject: (where: string) => run<{ ok: boolean; path?: string; error?: string }>("project", "check", where),
  addProject: (where: string) => run<{ path: string }>("project", "add", where),
  canPickFolder: () => "__TAURI_INTERNALS__" in window, // the folder picker is only in the desktop app
  pickFolder: () => bridge().invoke("plugin:dialog|open", { options: { directory: true } }) as Promise<string | null>,
  thread: (id: string, since = 0) => bridge().invoke("threads_read", { id, since }) as Promise<Thread>,
  markdown: (id: string) => run<{ markdown: string; name: string }>("view", "markdown", id),
  markThread: (id: string, mark: { title?: string; pinned?: boolean; archived?: boolean; project?: string; handedFrom?: string; handedTo?: string }) =>
    text("thread", id, ...Object.entries(mark).map(([k, v]) =>
      `${({ handedFrom: "handed_from", handedTo: "handed_to" } as Record<string, string>)[k] ?? k}=${v === true ? "on" : v || ""}`)),
  /** The message that hands a thread to the other tool: its summary and the files changed. */
  handover: (id: string) => run<{ text: string; title: string }>("view", "handover", id),
  startState: () => run<StartState>("view", "start"),
  markStart: (key: "seen" | "skipped") => run<StartState>("start", key),
  /** Where a thread stands: kept with it once its context passes 85%, worked out afresh before that. */
  threadCheckpoint: (id: string) => run<Checkpoint>("view", "checkpoint", id),
  search: (query: string) => run<Found[]>("search", query),
  sharedChat: (id: string) => run<Partial<SharedChat> & { text?: string }>("share", "read", id),
  shared: () => run<{ chats?: SharedChat[] }>("view", "shared").then((r) => r.chats ?? []),
  /** Sets who sees a chat: `org`, `team:<name>`, or `off` for only you. */
  shareChat: (id: string, to: string, title: string) => run<unknown>("share", "chat", id, to, title),
  /** Everyone in a team, and which teams each is in. */
  teamPeople: () => run<{ name: string; teams: string[] }[]>("view", "people"),
  used: () => {
    const until = Date.now() / 1000
    return usageReport<{ chats: Record<string, Used>; tickets: Record<string, Used>; limits: PlanLimit[] }>(until - 60 * 86400, until, "", "")
  },
  copy: (folder: string, name: string, start = "") =>
    run<{ path: string; branch: string; base: string; setup?: string }>("git", "copy", folder, name, ...(start ? ["--from", start] : [])),
  branches: (folder: string) => run<{ branches: string[]; current: string }>("git", "branches", folder),
  setup: (folder: string, command?: string) => run<{ setup: string }>("git", "setup", folder, ...(command === undefined ? [] : [command])),
  copies: () => run<Copy[]>("git", "copies"),
  /** `seen` is the code from the warning about unsaved work; without it, only a clean copy goes. */
  removeCopy: (folder: string, seen?: string) => run<{ warning?: string }>("git", "remove", folder, ...(seen ? ["--confirm", seen] : [])),
  tickets,
  setTicket,
  addTicket: (folder: string, title: string) => bridge().invoke("tickets_add", { folder, title, body: "" }) as Promise<Ticket>,
  deleteTicket: (id: string) => run<{ deleted: string }>("tickets", "delete", id),
  /** Who a project's tickets can go to, and whether they are shared through its repo. */
  people: (folder: string) => run<People>("tickets", "people", folder),
  shareTickets: (folder: string, on: boolean) => run<People>("tickets", "share", folder, ...(on ? [] : ["off"])),
  syncTickets: (folder: string) => run<{ on: boolean }>("tickets", "sync", folder),
  beginTicket: (id: string) => bridge().invoke("tickets_begin", { id }) as Promise<Ticket & { prompt: string }>,
  agents: () => run<Agent[]>("view", "agents"),
  addLead: (name: string, folder: string) => text("agent", "new", name, "--project", folder, "--every", "30"),
  templates: (community = false) => run<TemplateCatalog>("view", "templates", ...(community ? ["--community"] : [])),
  installTemplate: (id: string, fields: TemplateInstall) =>
    run<{ name: string; started: boolean }>("templates", "install", id, JSON.stringify(fields)),
  shareTemplate: (id: string, fields: TemplateSettings) => run("templates", "share", id, JSON.stringify(fields)),
  unshareTemplate: (id: string) => run("templates", "unshare", id),
  newAgent: (o: {
    name: string; goal: string; project: string; every: number; tool: Tool; model: string; template?: string
    on?: TriggerKind[]; at?: string; action?: TriggerAction
  }) =>
    text("agent", "new", o.name, `--goal=${o.goal}`, `--project=${o.project}`, `--every=${o.every}`,
      `--plan=${o.tool === "codex" ? "codex" : "claude-code"}`, `--model=${o.model}`, ...(o.template ? [`--template=${o.template}`] : []),
      ...(o.on?.length ? [`--on=${o.on.join(",")}`] : []), ...(o.at ? [`--at=${o.at}`] : []),
      ...(o.on?.length && o.action ? [`--action=${o.action}`] : [])),
  agentTurn: (name: string) => text("agent", "turn", name),
  // "--" keeps a message that starts with a dash from being read as an option.
  agentSay: (name: string, message: string) => text("agent", "say", name, ...(message.startsWith("-") ? ["--"] : []), message),
  agentPause: (name: string, paused: boolean) => text("agent", paused ? "pause" : "resume", name),
  agentModel: (name: string, model: string) => text("agent", "model", name, model),
  agentEvery: (name: string, minutes: number) => text("agent", "set", name, `--every=${minutes}`),
  agentRuns: (name: string, runs: number) => text("agent", "set", name, `--runs=${runs}`),
  agentWip: (name: string, wip: number) => text("agent", "set", name, `--wip=${wip}`),
  agentLight: (name: string, light: boolean) => text("agent", "set", name, `--light=${light ? "on" : "off"}`),
  agentConnectors: (name: string, connectors: string[]) => text("agent", "set", name, `--connectors=${JSON.stringify(connectors)}`),
  agentPush: (name: string, push: boolean) => text("agent", "set", name, `--push=${push ? "on" : "off"}`),
  agentTriggers: (name: string, o: { on?: TriggerKind[]; off?: TriggerKind[]; at?: string; action?: TriggerAction }) =>
    text("agent", "set", name, ...(o.on?.length ? [`--on=${o.on.join(",")}`] : []), ...(o.off?.length ? [`--off=${o.off.join(",")}`] : []),
      ...(o.at ? [`--at=${o.at}`] : []), ...(o.action ? [`--action=${o.action}`] : [])),
  openFile: (folder: string, path: string, line?: string) => text("open", folder, path, ...(line ? [line] : [])),
  openFolder: (folder: string) => text("open", folder),
  editor: () => run<{ editor: Editor }>("view", "editor"),
  setEditor: (editor: Editor) => run<{ editor: Editor }>("editor", editor),
  plans: () => run<Plan[]>("view", "models"),
  accounts: () => run<Partial<Record<Tool, Account[]>>>("view", "accounts"),
  addAccount: (tool: Tool, name: string) => text("accounts", "add", tool, name),
  switchAccount: (tool: Tool, name: string) => text("accounts", "use", tool, name),
  removeAccount: (tool: Tool, name: string) => text("accounts", "remove", tool, name),
  providers: () => run<Provider[]>("view", "providers"),
  addProvider: (name: string, baseUrl: string, envKey: string, model: string) =>
    run<Provider>("provider", "add", name, baseUrl, envKey, model),
  removeProvider: (id: string) => run<Provider[]>("provider", "remove", id),
  vault: () => run<Vault>("vault", "list"),
  /** The value goes on stdin, so it is never an argument a process list could show. */
  setVault: async (name: string, value: string, project: string) =>
    JSON.parse(String(await bridge().invoke("gyoza", { args: ["vault", "set", name, ...(project ? ["--project", project] : [])], input: value }))) as VaultName,
  removeVault: (name: string, scope: string) => run<VaultName[]>("vault", "remove", name, ...(scope === "all" ? [] : ["--project", scope])),
  limits: () => run<Partial<Record<Tool, { resets: number; text: string }>>>("view", "limits"),
  later: () => run<Later[]>("view", "later"),
  /** Holds a message, or a ticket's run, until its plan resets. Empty values are left out. */
  sendAtReset: (kind: Later["kind"], fields: Record<string, string | string[]>) =>
    run<Later>("later", "add", kind, ...Object.entries(fields).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).filter(Boolean).map((x) => `${k}=${x}`))),
  cancelLater: (id: string) => run<{ cancelled: string }>("later", "cancel", id),
  budget: (kind: "ticket" | "agent", who: string) => run<{ budget?: Budget | null; spent: Spent }>("view", "budget", kind, who),
  setBudget: (kind: "ticket" | "agent", who: string, b: { tokens?: string; usd?: string }) =>
    run<{ budget?: Budget | null; spent: Spent }>("budget", kind, who, `tokens=${b.tokens ?? ""}`, `usd=${b.usd ?? ""}`),
  levels: () => run<Level[]>("view", "knowledge"),
  learning: () => run<Learning>("view", "curator"),
  recurring: () => run<Recurring>("view", "recurring"),
  setRecurring: (on: boolean) => run<Recurring>("recurring", on ? "on" : "off"),
  fileRecurring: (problem: string, project: string) => run<Ticket>("recurring", "file", problem, project),
  /** The wider levels knowledge can be shared into. */
  places: () => run<Places>("view", "places"),
  shareKnowledge: (path: string, to: string) => run<{ text: string }>("teach", "share", path, to),
  setTeams: (person: string, teams: string[]) => text("teams", person, ...teams),
  removeFromTeam: (person: string, team: string) => text("teams", person, "--remove", team),
  waiting: () => run<Waiting[]>("view", "waiting"),
  approve: (w: Waiting) => text("approve", w.kind === "test" ? "test" : "live", w.scope),
  drop: (scope: string, path: string) => text("drop", "--scope", scope, "--path", path),
  remember: (text: string) => run<{ text: string }>("teach", "remember", text),
  wrong: (text: string, where: string) => run<{ text: string }>("teach", "wrong", text, where),
  exportKnowledge: () => run<{ path: string }>("export"),
  reveal: (path: string) => text("export", "--reveal", path),
  team: () => run<Member[]>("team"),
  teamMessages: (opts?: { thread?: string; member?: string; root?: string; limit?: number; offset?: number }) => run<TeamMessage[]>("team", "messages",
    ...(opts?.thread ? ["--thread", opts.thread] : []),
    ...(opts?.root ? ["--root", opts.root] : []),
    ...(opts?.member ? ["--with", opts.member] : []),
    ...(opts?.limit === undefined ? [] : ["--limit", String(opts.limit)]),
    ...(opts?.offset === undefined ? [] : ["--offset", String(opts.offset)])),
  teamRead: (from: string, ids: string) => run<unknown>("team", "read", "--from", from, "--ids", ids),
  /** Sends a message, and returns what became of it in words. */
  teamSend: (to: string, message: string, opts?: { from?: string; replyTo?: string; thread?: string }) => text("team", "send", to, message,
    ...(opts?.from ? ["--from", opts.from] : []),
    ...(opts?.replyTo ? ["--reply-to", opts.replyTo] : []),
    ...(opts?.thread ? ["--thread", opts.thread] : [])),
  /** How a message starts a cloud agent: the address and key of its webhook. Empty takes them away. */
  teamWake: (name: string, url: string, key: string) => bridge().invoke("gyoza", { args: ["team", "wake", name], input: JSON.stringify({ url, key }) }),
  teamHistory: (name: string, on: boolean) => run<Member[]>("team", "history", name, on ? "on" : "off"),
  /** The address a cloud agent connects to. It holds that agent's key. */
  teamLink: (name: string) => text("team", "link", name),
  teamCheck: (name: string) => run<TeamCheck>("team", "check", name),
  /** Revokes a cloud agent's key, so its link stops working. Its messages stay. */
  teamRemove: (name: string) => run<Member[]>("team", "remove", name),
  devices: () => run<DeviceList>("devices"),
  allowDevices: (on: boolean) => run<DeviceList>("devices", on ? "on" : "off"),
  deviceCode: () => run<{ url: string; lasts: number; https?: boolean; warning?: string }>("devices", "code"),
  removeDevice: (id: string) => run<DeviceList>("devices", "remove", id),
  renameDevice: (id: string, name: string) => run<DeviceList>("devices", "rename", id, name),
  accountLink: () => run<AccountLink>("account"),
  joinAccount: (url: string, name: string, tunnel: string, pin: string) => run<AccountLink>("account", "link", url, "--name", name, "--tunnel", tunnel, "--pin", pin),
  pollAccount: () => run<AccountLink>("account", "poll"),
  leaveAccount: () => run<AccountLink>("account", "unlink"),
  setBrowserAccess: (id: string, grant: "view" | "control") => run<AccountLink>("account", "allow", id, grant),
  limitBrowser: (id: string) => run<AccountLink>("account", "limit", id),
  removeBrowser: (id: string) => run<AccountLink>("account", "drop", id),
  continueThread: (id: string) => run<AccountLink>("account", "resume", id),
  clearContinueThread: () => run<AccountLink>("account", "resume", "--clear"),
  pushInfo: () => pushCall<PushInfo>({ action: "info" }),
  savePush: (subscription: PushSubscriptionBody | null) => pushCall<{ subscribed: boolean }>({ subscription }),
  connectors: () => run<Connector[]>("view", "connectors"),
  pendingPrompts: () => run<LivePrompt[]>("view", "prompts"),
  addConnector: (name: string, target: string, tools: "claude" | "codex" | "both") => run<{ ok: boolean }>("connectors", "add", name, target, tools),
  removeConnector: (name: string, tools: "claude" | "codex" | "both") => run<{ ok: boolean }>("connectors", "remove", name, tools),
  setConnector: (name: string, tools: "claude" | "codex" | "both", on: boolean) => run<{ ok: boolean }>("connectors", on ? "on" : "off", name, tools),
  loginConnector: (tool: "claude" | "codex", name: string) => run<{ ok: boolean }>("connectors", "login", tool, name),
  workspace: () => run<Workspace>("view", "workspace"),
  changeWorkspace: (...args: string[]) => run<unknown>("workspace", ...args),
  credit: (to?: "on" | "off") => run<{ on: boolean }>("git", "credit", ".", ...(to ? [to] : [])),
  updateEngine: () => text("update"),
  /** The version of a newer app, if there is one. With `install`, the app replaces itself and restarts. */
  appUpdate: (install: boolean) => desktop ? (bridge().invoke("app_update", { install }) as Promise<string | null>) : Promise.resolve(null),
  usage: (days: number, project: string, tool: string) =>
    usageReport<Usage>(Date.now() / 1000 - days * 86400, Date.now() / 1000 + 3600, project, tool),
  activity: () => run<{ weeks: Week[] }>("view", "activity"),
  /** Runs a tool's own installer or sign-in, which opens the browser. */
  connect: (id: string, tool: Tool, step: "install" | "login" | "key", on: (e: Output | SignIn) => void) => stream("connect", id, [tool, step], on),
  reply: (id: string, message: object) => bridge().invoke("reply", { id, message }),
  stop: (id: string) => bridge().invoke("stop", { id }),
  /** Speech to text on this Mac. `words` are names to expect. */
  listen(words: string[], on: (e: Heard) => void) {
    const channel = new (bridge().Channel)()
    channel.onmessage = (line) => on(JSON.parse(line) as Heard)
    return bridge().invoke("voice_start", { words, onEvent: channel })
  },
  stopListening: () => bridge().invoke("voice_stop"),
  /** What a new Claude thread loads that it can start without. */
  loads: () => run<{ rules: { files: number; kb: number } }>("view", "loads"),
  commands: (folder: string, tool: Tool) => run<{ name: string; about: string; kind: string; insert: string }[]>("view", "commands", folder || ".", tool),
  agentSetup: (folder: string) => run<AgentFiles>("view", "setup", folder),
  /** A snapshot of the folder's files; the id is empty outside a repo. */
  checkpoint: (folder: string) => run<{ id: string }>("git", "checkpoint", folder),
  rewind: (folder: string, id: string) => run<{ restored: number; removed: number }>("git", "rewind", folder, id),
  endTicket: (id: string, o: { ok: boolean; tool: Tool; access: string; chat: string; limit: string }) =>
    run("tickets", "end", id, `access=${o.access}`, `ok=${o.ok ? 1 : ""}`, `agent=${o.tool}`, `chat=${o.chat}`, `limit=${o.limit}`),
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
    const listening = tauri().event?.listen("tauri://drag-drop", (e) => {
      const paths = e.payload && typeof e.payload === "object" && "paths" in e.payload ? (e.payload as { paths?: string[] }).paths : []
      on(paths ?? [])
    })
    return () => void listening?.then((off) => off())
  },
  /** Desktop or browser notice. `thread` is opened when the notice is clicked. */
  async notify(title: string, body: string, thread?: string) {
    try {
      if ("__TAURI_INTERNALS__" in window) {
        const allowed =
          (await bridge().invoke("plugin:notification|is_permission_granted")) ||
          (await bridge().invoke("plugin:notification|request_permission")) === "granted"
        if (allowed) await bridge().invoke("plugin:notification|notify", { options: { title, body, extra: thread ? { thread } : {} } })
        return
      }
      if (!("Notification" in window)) return
      const allowed = Notification.permission === "granted" || (await Notification.requestPermission()) === "granted"
      if (!allowed) return
      const notice = new Notification(title, { body })
      notice.onclick = () => {
        window.focus()
        if (thread) dispatchEvent(new CustomEvent("open-thread", { detail: thread }))
      }
    } catch { /* notifications are off, or this window cannot show them */ }
  },
  /** Opens a thread when a desktop notification for it is clicked. */
  onOpenThread(on: (id: string) => void) {
    const listening = tauri().event?.listen("open-thread", (e) => {
      if (typeof e.payload === "string" && e.payload) on(e.payload)
    })
    const fromBrowser = (e: globalThis.Event) => {
      const id = (e as CustomEvent<string>).detail
      if (id) on(id)
    }
    addEventListener("open-thread", fromBrowser)
    return () => {
      void listening?.then((off) => off())
      removeEventListener("open-thread", fromBrowser)
    }
  },
  /** Keeps the Mac awake while agents work. False when this window cannot do that. */
  keepAwake: (on: boolean) =>
    "__TAURI_INTERNALS__" in window ? (bridge().invoke("keep_awake", { on }) as Promise<boolean>) : Promise.resolve(false),
  send(o: {
    run: string; tool: Tool; folder: string; text: string; resume: string; model: string; effort: string; access: string
    without: string[]; browser: Browser; files: string[]; off: string[]; fork?: boolean; through?: string; lead?: boolean; main?: boolean; handover?: string; title?: string
  }, on: (e: Event) => void) {
    const flag = (name: string, value: string) => (value ? [name, value] : [])
    const args = [
      "--live", "--access", o.access, ...flag("--resume", o.resume), ...flag("--through", o.through || ""), ...(o.fork ? ["--fork"] : []),
      ...(o.handover ? ["--handover", o.handover] : []), ...flag("--title", o.title || ""),
      ...flag("--model", o.model), ...flag("--effort", o.effort), ...flag("--without", o.without.join(",")), "--off", o.off.join(","),
      ...(o.browser ? ["--browser", o.browser] : []), ...(o.lead ? ["--lead"] : []), ...(o.main ? ["--main"] : []), ...o.files.flatMap((f) => ["--attach", f]),
      "--", o.tool, o.folder, o.text,
    ]
    return stream("chat", o.run, args, on)
  },
  /** One message to Gyoza itself, which can look things up in the app and act on them. */
  ask: (o: { run: string; tool: Tool; text: string; resume: string; files: string[] }, on: (e: Event) => void) =>
    stream("chat", o.run, ["--ask", ...(o.resume ? ["--resume", o.resume] : []), ...o.files.flatMap((f) => ["--attach", f]), "--", o.tool, ".", o.text], on),
  /** Starts, continues or sends back tickets; `say` reaches their agents. */
  prompts: (folder: string) => run<(Prompt & { token: string; folder?: string; tool?: Tool; session?: string; chat?: string })[]>("tickets", "prompts", folder),
  answer: (folder: string, response: object) => bridge().invoke("gyoza", { args: ["tickets", "reply", folder], input: JSON.stringify(response) }),
  go: (ids: string[], say = "", access = "") => run<string[]>("tickets", "go", ...ids, ...(access ? [`--access=${access}`] : []), ...(say ? [`--say=${say}`] : [])),
  files: (folder: string) => run<{ items: { path: string; dir: boolean }[] }>("view", "files", folder),
  openUrl: (url: string) => text("open-url", url),
  selected: (folder: string, action: "commit" | "undo", version: string, picks: Map<string, number[] | null>, message: string) =>
    run("git", "selected", folder, action, version, JSON.stringify(Object.fromEntries(picks)), message),
  review: (folder: string, tool: string, scope: string) =>
    run<{ findings: { file: string; line: number; text: string }[]; summary: string }>("view", "review", folder, tool, scope),
  pullStatus: (folder: string) => run<{ number?: number; state: string; url: string; title: string
    checks: { name: string; state: string; url?: string }[]; comments: { text: string; url: string }[] }>("git", "pr-status", folder),
  /** The thread's pull request watch; `on` turns it on or off when given. */
  prWatch: (thread: string, on?: boolean) =>
    run<{ on: boolean; repo: string; number: number }>("ci", "pr", thread, ...(on === undefined ? [] : [on ? "on" : "off"])),
  /** One pull request watch check: new failures and comments go to the thread's agent. */
  prPoll: (thread: string) => run<{ on: boolean; repo: string; number: number }>("ci", "pr", thread, "poll"),
  pulls: () => run<PullRequest[]>("view", "pulls", "--all"),
  pull: (folder: string, number: number) => run<PullDetail>("prs", "show", folder, String(number)),
  /** Joins the pull request into its base, reviews it, and pushes if it passes. */
  reviewPull: (folder: string, number: number) => run<{ merged: number[]; commit: string; ran: string }>("prs", "review", folder, String(number)),
  /** Merges the pull request on GitHub only if its head is still the one shown. */
  mergePull: (folder: string, number: number, head: string, method: string) =>
    run<{ merged: number; method: string; head: string }>("prs", "merge", folder, String(number), head, "--method", method),
  changes: (folder: string, commit?: string) => run<Changes>("view", "changes", folder, ...(commit ? [commit] : [])),
  file: (folder: string, path: string, rev?: string) => run<{ text: string; binary?: boolean }>("view", "file", folder, path, ...(rev ? [rev] : [])),
  /** Replaces a file's text in the thread's folder. */
  saveFile: async (folder: string, path: string, text: string) => {
    await bridge().invoke("gyoza", { args: ["git", "save", folder, path], input: text })
  },
  undo: (folder: string, path: string) => run("git", "undo", folder, path),
  commit: (folder: string, message: string) => run("git", "commit", folder, message),
  pullRequest: (folder: string, draft = false, screens = false) =>
    run<{ url: string }>("git", "pr", folder, ...(draft ? ["--draft"] : []), ...(screens ? ["--screens"] : [])),
  merge: (folder: string) => run<{ into: string; conflicts: string[] }>("git", "merge", folder),
  update: (folder: string) => run<{ from: string; conflicts: string[] }>("git", "update", folder),
  scripts: (folder: string) => run<Script[]>("scripts", folder),
  exec: (id: string, folder: string, cmd: string, on: (e: Output) => void) => stream("exec", id, [folder, cmd], on),
}

export function ago(seconds: number) {
  const m = Math.round((Date.now() / 1000 - seconds) / 60)
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export const isLive = (chat: { time: number; state?: string }) => chat.state ? chat.state === "live" : Date.now() / 1000 - chat.time < 30
export const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
/** A short time left until `at`, such as 2h 10m or 3d 4h. Empty once it has passed. */
export function timeLeft(at: number, now = Date.now() / 1000) {
  const seconds = at - now
  if (seconds <= 0) return ""
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 1) return "under a minute"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60), rest = minutes % 60
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`
  const days = Math.floor(hours / 24), more = hours % 24
  return more ? `${days}d ${more}h` : `${days}d`
}
/** A thread's first message as a name, without the tags tools add to it. */
export const chatTitle = (title?: string) =>
  (title ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().replace(/^Review ticket (\S+) in this folder before it is merged.*/, "Review of $1") || "Pasted text"
export const usedText = (u: Used) =>
  `${u.total >= 1e6 ? `${(u.total / 1e6).toFixed(1)}M` : `${Math.round(u.total / 1000)}k`} · $${u.cost.toFixed(2)}`

/** A paired phone or computer: it can use the Mac, but settings kept for the Mac are read-only. */
export const paired = !desktop && (window as unknown as { __GYOZA_PAIRED__?: boolean }).__GYOZA_PAIRED__ === true

/** Opens a web link in the browser on the Mac, or a new tab in a browser or phone. */
export async function openLink(href: string) {
  if (!desktop) {
    window.open(href, "_blank", "noopener")
    return
  }
  await gyoza.openUrl(href)
}

export function openShell(id: string, folder: string, cols: number, rows: number, receive: (data: string) => void, fail: (e: unknown) => void, kept: (on: boolean) => void) {
  const onData = new (bridge().Channel)()
  onData.onmessage = receive
  const ready = bridge().invoke("term_open", { id, folder, cols, rows, onData })
  void ready.then((on) => kept(on === true)).catch(fail)
  let writes = ready
  return {
    write(data: string) {
      writes = writes.then(() => bridge().invoke("term_write", { id, data })).catch(fail)
    },
    resize(cols: number, rows: number) {
      void ready.then(() => bridge().invoke("term_resize", { id, cols, rows })).catch(fail)
    },
    close() {
      onData.onmessage = () => {}
      void ready.then(() => bridge().invoke("term_close", { id })).catch(fail)
    },
  }
}
