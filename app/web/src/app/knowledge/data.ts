import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { recent, useProjects } from "@/app/data"
import { gyoza, type Chat, type Level, type Waiting } from "@/lib/gyoza"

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

export function fileTitle(path: string) {
  const name = path.replace(/^(skills|domain)\//, "").replace(/(\/SKILL)?\.md$/, "").replace(/[-_]/g, " ")
  return name.charAt(0).toUpperCase() + name.slice(1)
}

const fileKind = (path: string) =>
  path === "goals.md" ? "Goals" : path === "skills/standard-work/SKILL.md" ? "Standard work" : path.startsWith("domain/") ? "Background" : "How to"

const body = (content: string) => content.replace(/^---\n[\s\S]*?\n---\n/, "").trim()
const firstLine = (text: string) => text.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? ""

export type Entry = {
  key: string; scope: string; kind: string; title: string; about: string; text: string
  path?: string; trying?: boolean; evidence?: string[]
}

/** One level's files and memory as one list. */
export function entries({ scope, files, memory }: Level): Entry[] {
  const note = (kind: string, text: string, n: number, more?: Partial<Entry>): Entry =>
    ({ key: `${scope}/${kind}/${n}`, scope, kind, title: text, about: "", text, ...more })
  return [
    ...files.filter((f) => /^(goals\.md|domain\/.+\.md|skills\/[^/]+\/SKILL\.md)$/.test(f.path)).map((f) => ({
      key: `${scope}/${f.path}`, scope, kind: fileKind(f.path), title: fileTitle(f.path), path: f.path,
      about: f.content.match(/^description:\s*(.+)$/m)?.[1] ?? firstLine(body(f.content)),
      text: body(f.content), trying: f.status === "untested",
    })),
    ...(memory.profile.preferences ?? []).map((p, n) => note("Preference", p, n)),
    ...memory.facts.map((f, n) => note("Fact", f.content, n)),
    ...memory.episodes.map((e, n) => note("Past session", e.situation, n,
      { text: `${e.situation}\n\n**Tried:** ${e.tried}\n\n**Result:** ${e.outcome}` })),
    ...memory.notes.map((x, n) => note("New note", x.text, n, { evidence: x.evidence })),
  ]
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
