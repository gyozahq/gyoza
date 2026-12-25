import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { recent, useProjects } from "@/app/data"
import { gyoza, type Chat, type KnowledgeFile, type Level, type Loads, type Waiting } from "@/lib/gyoza"

/** A slow view: the last copy shows at once while a fresh one loads behind it. */
function useKept<T>(name: string, load: () => Promise<T>) {
  const key = `gyoza-knowledge:${name}`
  const [kept] = useState<T | undefined>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined } catch { return undefined }
  })
  return useQuery({
    queryKey: ["knowledge", name],
    queryFn: async () => {
      const fresh = await load()
      try { localStorage.setItem(key, JSON.stringify(fresh)) } catch { /* too big to keep */ }
      return fresh
    },
    initialData: kept,
    initialDataUpdatedAt: 0,
    staleTime: 30_000,
  })
}

export const useLevels = () => useKept("levels", gyoza.levels)
export const useLearning = () => useKept("learning", gyoza.learning)
export const useWaiting = () => useKept("waiting", gyoza.waiting)

/** Where something applies, in plain words. */
export function whereName(scope: string) {
  const [kind, name = ""] = scope.split(/:(.*)/)
  if (kind === "org") return "Your workspace"
  if (kind === "team") return `Team ${name}`
  if (kind === "project") return name
  if (kind === "person") return "You"
  return name.endsWith("claude-code") ? "Claude Code" : name.endsWith("codex") ? "Codex" : "One agent"
}

export const MEMORY = "memory.json"

export type TreeFile = {
  key: string; scope: string; path: string; content: string; lines: number
  status?: "production" | "untested"; loads?: Loads; memory?: boolean
}

export type TreeGroup = { id: string; title: string; files: TreeFile[] }

const order = (path: string) =>
  path === "goals.md" ? 0 : path.startsWith("domain/") ? 1 : path.startsWith("skills/") ? 2 : path === MEMORY ? 4 : 3

function treeFile(level: Level, file: KnowledgeFile): TreeFile {
  return {
    key: `${level.scope}/${file.path}`, scope: level.scope, path: file.path, content: file.content,
    lines: file.lines ?? (file.content ? file.content.split("\n").length : 0),
    status: file.status, loads: file.loads,
  }
}

function memoryFile(level: Level): TreeFile {
  const content = level.memory_file?.content ?? JSON.stringify(level.memory, null, 1)
  return {
    key: `${level.scope}/${MEMORY}`, scope: level.scope, path: MEMORY, content, memory: true,
    lines: level.memory_file?.lines ?? (content ? content.split("\n").length : 0),
    loads: level.memory_file?.loads,
  }
}

function filesOf(level: Level): TreeFile[] {
  return [...level.files.filter((f) => !f.path.startsWith("proposals/")).map((f) => treeFile(level, f)), memoryFile(level)]
    .sort((a, b) => order(a.path) - order(b.path) || a.path.localeCompare(b.path))
}

/** You, then each project, then the workspace, then one agent. */
export function groups(levels: Level[]): TreeGroup[] {
  const of = (test: (scope: string) => boolean) => levels.filter((l) => test(l.scope))
  const one = (id: string, title: string, list: Level[]): TreeGroup =>
    ({ id, title, files: list.flatMap(filesOf) })
  return [
    one("you", "You", of((s) => s.startsWith("person:"))),
    ...of((s) => s.startsWith("project:")).map((l) => one(l.scope, `Project ${l.scope.slice(8)}`, [l])),
    one("workspace", "Your workspace", of((s) => s === "org" || s.startsWith("team:"))),
    ...of((s) => s.startsWith("agent:")).map((l) => one(l.scope, whereName(l.scope), [l])),
  ].filter((g) => g.files.length)
}

export function findFile(levels: Level[], scope: string, path: string) {
  return groups(levels).flatMap((g) => g.files).find((f) => f.scope === scope && f.path === path)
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
