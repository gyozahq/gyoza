import type { ActionId } from "./shortcuts"

export type PaletteGroup = "Actions" | "Pages" | "Settings"

export type PaletteCommand = {
  id: string
  group: PaletteGroup
  title: string
  about?: string
  keywords?: string[]
  shortcut?: ActionId
  macOnly?: boolean
  to?: string
  template?: string
  tool?: string
}

export type PaletteThread = {
  id: string
  saved: boolean
  folder?: string
  handoff: { tool: "claude" | "codex" | "grok"; name: string }[]
  pr?: { number: number; title: string; url: string }
  watching?: boolean
}

export type PaletteContext = {
  mac: boolean
  desktop?: boolean
  hasPulls?: boolean
  templates?: { id: string; name: string; about: string; path: string }[]
  learning?: boolean
  thread?: PaletteThread
}

/** Settings tabs, in the order Settings shows them. The first one opens by default. */
export const SETTINGS_TABS = [
  ["connections", "Plans and connections"],
  ["general", "General"],
  ["devices", "Devices"],
  ["team", "Team and copies"],
  ["usage", "Usage"],
  ["privacy", "Privacy"],
  ["vault", "Vault"],
] as const

/** Old tab addresses and the tab that now holds them, so saved links still open. */
const MOVED_TABS: Record<string, string> = { workspace: "team", copies: "team" }

/** The tab a /settings/<section> address opens: its own, the one it moved to, or the first. */
export function settingsTab(section?: string) {
  const key = MOVED_TABS[section ?? ""] ?? section
  return SETTINGS_TABS.find(([k]) => k === key)?.[0] ?? SETTINGS_TABS[0][0]
}

/** Every command the ⌘K search can run, before filtering by what was typed. */
export function paletteCommands(ctx: PaletteContext): PaletteCommand[] {
  const creating: PaletteCommand[] = [
    { id: "newAgent", group: "Actions", title: "New agent", about: "Start an agent on a schedule.", keywords: ["create", "bot", "template"], macOnly: true },
    ...(ctx.templates ?? []).map((t): PaletteCommand => ({
      id: `newAgent:${t.id}`, group: "Actions", title: `New agent from ${t.name}`, about: t.about,
      keywords: ["new agent", "template", t.id], template: t.path, macOnly: true,
    })),
  ]
  const actions: PaletteCommand[] = [
    { id: "newChat", group: "Actions", title: "New chat", about: "Start a chat on any project.", keywords: ["home", "thread", "ask"], shortcut: "newThread" },
    ...(ctx.mac ? creating : []),
    { id: "addProject", group: "Actions", title: "Add project", about: "Add a folder or GitHub repo.", keywords: ["folder", "repo", "github", "open"] },
  ]
  if (ctx.mac) {
    actions.push({ id: "showCode", group: "Actions", title: "Pair a device", about: "Show the code to scan from your phone.", keywords: ["show code", "phone", "device", "connect", "qr"], macOnly: true })
    if (ctx.learning !== undefined) {
      actions.push({
        id: ctx.learning ? "stopLearning" : "startLearning", group: "Actions",
        title: ctx.learning ? "Stop learning" : "Start learning",
        about: ctx.learning ? "Stop Gyoza learning from your chats." : "Learn from your chats with your own plan.",
        keywords: ["learning", ctx.learning ? "turn off" : "turn on"], macOnly: true,
      })
    }
  }
  actions.push({ id: "toggleTheme", group: "Actions", title: "Toggle theme", about: "Switch between light and dark.", keywords: ["light", "dark", "appearance"] })
  if (ctx.thread) {
    const { saved, handoff, pr, watching, folder } = ctx.thread
    if (pr) {
      actions.push({ id: "openPr", group: "Actions", title: `Open pull request #${pr.number}`, about: pr.title, keywords: ["current thread's pr", "current thread pr", "pull request", "pr", "github"] })
      if (saved) {
        actions.push({
          id: "watchPr", group: "Actions",
          title: watching ? `Stop watching pull request #${pr.number}` : `Watch pull request #${pr.number}`,
          about: watching ? "Stop sending new failures and comments to this thread." : "Send new failures and comments to this thread.",
          keywords: ["current thread's pr", "current thread pr", "watch", "pull request", "pr", "ci", "checks"],
        })
      }
    }
    if (saved) {
      for (const h of handoff) {
        actions.push({
          id: `handoff:${h.tool}`, group: "Actions", title: `Continue this in ${h.name}`,
          about: "Start a new thread on that tool with a summary of this one.",
          keywords: ["hand off", "handoff", "continue", "thread", h.tool], tool: h.tool,
        })
      }
    }
    if (ctx.mac && ctx.desktop && folder) {
      actions.push({
        id: "openEditor", group: "Actions", title: "Open in your editor", about: "Open this thread's folder in your editor.",
        keywords: ["editor", "folder", "vscode", "cursor", "zed", "xcode", "code"], macOnly: true,
      })
    }
  }
  const pages: PaletteCommand[] = [
    { id: "needs", group: "Pages", title: "Needs you", about: "Everything waiting for you.", keywords: ["inbox", "waiting", "questions"], to: "/needs" },
    { id: "threads", group: "Pages", title: "All chats", about: "Every chat, shared and archived ones too.", keywords: ["threads", "chats", "archived", "shared"], to: "/threads" },
    { id: "knowledge", group: "Pages", title: "Knowledge", about: "Goals, domains and skills.", to: "/knowledge" },
    { id: "memory", group: "Pages", title: "Memory", about: "What your agents remember.", to: "/memory" },
    { id: "learning", group: "Pages", title: "Learning", about: "What Gyoza changed and why.", to: "/learning" },
    { id: "agents", group: "Pages", title: "Agents", about: "Agents you run on a schedule.", keywords: ["scheduled", "bots"], to: "/agents" },
    { id: "templates", group: "Pages", title: "Agent templates", about: "Browse built-in, team and community templates.", to: "/templates" },
  ]
  if (ctx.hasPulls) pages.push({ id: "pulls", group: "Pages", title: "Pull requests", about: "Open pull requests.", keywords: ["prs", "github"], to: "/pulls" })
  // The vault is kept for the Mac, as its Settings tab is.
  const settings: PaletteCommand[] = SETTINGS_TABS.filter(([key]) => ctx.mac || key !== "vault").map(([key, name]) => ({
    id: `settings:${key}`, group: "Settings", title: name, about: "Open this Settings tab.", keywords: ["settings", "tab", key],
    shortcut: key === SETTINGS_TABS[0][0] ? "settings" : undefined, to: `/settings/${key}`, macOnly: key === "vault" || undefined,
  }))
  return [...actions, ...pages, ...settings]
}

/** Commands whose title or keywords match every word typed. */
export function filterPalette(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return commands
  return commands.filter((c) => {
    const hay = [c.title, ...(c.keywords ?? [])].join(" ").toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
