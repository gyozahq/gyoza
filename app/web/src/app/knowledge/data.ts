import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { recent, useProjects } from "@/app/data"
import { gyoza, type Chat, type KnowledgeFile, type Level, type Loads, type Waiting } from "@/lib/gyoza"

/** A slow view: the last copy shows at once while a fresh one loads behind it. */
export function useKept<T>(name: string, load: () => Promise<T>, queryKey: string[] = ["knowledge", name], staleTime = 30_000, enabled = true) {
  const key = `gyoza-knowledge:${name}`
  const [kept] = useState<T | undefined>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined } catch { return undefined }
  })
  return useQuery({
    queryKey,
    queryFn: async () => {
      const fresh = await load()
      try { localStorage.setItem(key, JSON.stringify(fresh)) } catch { /* too big to keep */ }
      return fresh
    },
    initialData: kept,
    initialDataUpdatedAt: 0,
    staleTime,
    enabled,
  })
}

export const useLevels = () => useKept("levels", gyoza.levels)
export const useLearning = () => useKept("learning", gyoza.learning)
export const useConnectors = () => useKept("connectors", gyoza.connectors, ["connectors"], 300_000)
export const useWaiting = () => useKept("waiting", gyoza.waiting)

/** "product-design" as people read it. */
export const teamName = (slug: string) => (slug[0]?.toUpperCase() ?? "") + slug.slice(1).replace(/-/g, " ")

/** Where something applies, in plain words. */
export function whereName(scope: string) {
  const [kind, name = ""] = scope.split(/:(.*)/)
  if (kind === "org") return "Organization"
  if (kind === "team") return teamName(name)
  if (kind === "project") return name
  if (kind === "person") return "You"
  return name.endsWith("claude-code") ? "Claude Code" : name.endsWith("codex") ? "Codex" : "One agent"
}

export type TreeFile = {
  key: string; scope: string; path: string; content: string; lines: number; name: string; about: string; kind: Kind
  status?: "production" | "untested"; loads?: Loads; chats: string[]
}

export type Kind = "Goals" | "Domains" | "Skills" | "Other files"

const kindOf = (path: string): Kind =>
  path === "goals.md" ? "Goals" : path.startsWith("domain/") ? "Domains" : path.startsWith("skills/") ? "Skills" : "Other files"

/** "domain/ai-evaluation-research.md" and "skills/publish-project/SKILL.md" as names people read. */
export function nameOf(path: string) {
  const stem = path.replace(/\/SKILL\.md$/, "").replace(/\.\w+$/, "").split("/").pop()!.replace(/[-_]+/g, " ")
  return (stem[0].toUpperCase() + stem.slice(1)).replace(/\bAi\b/g, "AI").replace(/\blangchain\b/gi, "LangChain")
}

function treeFile(level: Level, file: KnowledgeFile): TreeFile {
  const { fields, body } = splitHead(file.content)
  const first = body.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.replace(/^[-*]\s+|[*`]/g, "") ?? ""
  return {
    key: `${level.scope}/${file.path}`, scope: level.scope, path: file.path, content: file.content,
    name: nameOf(file.path), kind: kindOf(file.path), about: (fields?.description || first).replace(/^["']|["']$/g, "").replace(/^Covers: (.)/, (_, c: string) => c.toUpperCase()),
    lines: file.lines ?? (file.content ? file.content.split("\n").length : 0), status: file.status, loads: file.loads, chats: file.chats ?? [],
  }
}

/** Every knowledge file. Memory is not here: it has its own page. */
export const filesIn = (levels: Level[]): TreeFile[] =>
  levels.flatMap((l) => l.files.filter((f) => !f.path.startsWith("proposals/")).map((f) => treeFile(l, f)))

export type Folder = { name: string; folders: Folder[]; files: TreeFile[] }

/** The files in the folders their paths name. */
export function inFolders(files: TreeFile[]) {
  const root: Folder = { name: "", folders: [], files: [] }
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    let at = root
    for (const name of file.path.split("/").slice(0, -1)) {
      let next = at.folders.find((f) => f.name === name)
      if (!next) at.folders.push(next = { name, folders: [], files: [] })
      at = next
    }
    at.files.push(file)
  }
  return root
}

export const findFile = (levels: Level[], scope: string, path: string) => filesIn(levels).find((f) => f.scope === scope && f.path === path)

export const MEMORIES = ["Preferences", "Facts", "Past work", "Notes", "About you"] as const
export type Memory = { key: string; kind: (typeof MEMORIES)[number]; text: string; more?: string; scope: string; by?: string; at?: string; evidence: string[] }

/** Everything remembered, at every level, as one list. */
export function memoriesIn(levels: Level[]): Memory[] {
  return levels.flatMap(({ scope, memory: m }) => {
    const one = (kind: Memory["kind"]) => (text: string, n: number, rest: Partial<Memory> = {}): Memory => ({ key: `${scope}/${kind}/${n}`, kind, text, scope, evidence: [], ...rest })
    return [
      ...(m.profile.preferences ?? []).map((t, n) => one("Preferences")(t, n)),
      ...m.facts.map((f, n) => one("Facts")(f.content, n, { evidence: f.evidence ?? [] })),
      ...m.episodes.map((e, n) => one("Past work")(e.situation, n, { more: `Tried: ${e.tried}\nResult: ${e.outcome}`, evidence: e.evidence ?? [] })),
      ...m.notes.map((x, n) => one("Notes")(x.text, n, { by: x.by, at: x.at, evidence: x.evidence ?? [] })),
      ...(m.profile.context ?? []).map((t, n) => one("About you")(t, n)),
    ]
  })
}

/** Every word typed has to be there, in any order. */
export function has(text: string, query: string) {
  const t = text.toLowerCase()
  return query.toLowerCase().split(/\s+/).every((w) => t.includes(w))
}

/** Skill header fields, and the Markdown after them. */
export function splitHead(content: string) {
  const m = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!m) return { fields: null as Record<string, string> | null, body: content }
  const fields: Record<string, string> = {}
  for (const line of m[1].split("\n")) {
    const at = line.indexOf(":")
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return { fields, body: m[2] }
}

export function loadLine(loads?: Loads) {
  if (!loads) return ""
  const who = loads.agents.join(" and ")
  if (loads.when === "always") return `${who} load this on every task.`
  if (loads.when === "needed") return `${who} load this only when a task needs it.`
  return `${who} always load ${loads.always}; they load ${loads.needed} when a task needs them.`
}

const sessionKey = (chat: Chat) => {
  const stem = chat.id.split("/").pop()!.replace(/\.jsonl$/, "")
  return (chat.tool === "codex" ? stem.slice(-36) : stem).slice(0, 12)
}

/** Lessons name a chat by the first 12 characters of its session id. */
export function useChatByKey() {
  const chats = recent(useProjects().data)
  return (key: string) => chats.find((c) => sessionKey(c) === key)
}

export const why = (error: unknown) => String(error).replace(/^Error: /, "")

const LATER = "gyoza-knowledge:not-now"
export const waitingId = (w: Waiting) => [w.scope, w.kind, ...w.files].join("|")

/** What has been put off on this computer. It comes back when its files change. */
export function useNotNow() {
  const [later, setLater] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(LATER) ?? "[]") } catch { return [] }
  })
  const save = (next: string[]) => { localStorage.setItem(LATER, JSON.stringify(next)); setLater(next) }
  return { isLater: (w: Waiting) => later.includes(waitingId(w)), putOff: (w: Waiting) => save([...later, waitingId(w)]), bringBack: () => save([]) }
}

export const needsYes = (w: Waiting) => w.kind !== "untested"

export type NotNow = ReturnType<typeof useNotNow>

/** How many things need a yes, for the tab. */
export const countWaiting = (all: Waiting[] | undefined, notNow: NotNow) =>
  (all ?? []).filter((w) => needsYes(w) && !notNow.isLater(w)).length
