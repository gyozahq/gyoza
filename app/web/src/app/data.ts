import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { useNavigate } from "react-router"

import { accessFor, type Access, type Message } from "@/app/thread-store"
import { gyoza, type Agent, type Chat, type Project, type Thread, type Tool } from "@/lib/gyoza"
import { mark, seen, skipped } from "@/lib/onboarding"

const liveChat = (projects: Project[] = []) => projects.some((p) => p.chats.some((c) => c.state === "live" || Date.now() / 1000 - c.time < 30))

export const useProjects = () => useQuery({
  queryKey: ["projects"],
  queryFn: gyoza.projects,
  refetchInterval: (q) => (liveChat(q.state.data) ? 4_000 : 15_000),
})
export const useAgents = () => useQuery({ queryKey: ["agents"], queryFn: gyoza.agents, refetchInterval: 15_000 })
export const usePlans = (enabled = true) => useQuery({ queryKey: ["plans"], queryFn: gyoza.plans, staleTime: 300_000, enabled })
export const useLimits = () => useQuery({ queryKey: ["limits"], queryFn: gyoza.limits, refetchInterval: 60_000 })
export function useStartState() {
  const queries = useQueryClient()
  const state = useQuery({ queryKey: ["start"], queryFn: gyoza.startState, staleTime: 60_000 })
  useEffect(() => {
    if (!state.data) return
    const keys = (["seen", "skipped"] as const).filter((key) => !state.data[key] && (key === "seen" ? seen() : skipped()))
    if (!keys.length) return
    void keys.reduce((pending, key) => pending.then(() => gyoza.markStart(key)), Promise.resolve(state.data))
      .then((next) => queries.setQueryData(["start"], next)).catch(() => {})
  }, [state.data, queries])
  return state
}
/** Saves a first-run step in this browser and in the engine, so every browser and later opens see it. */
export function useRememberStart() {
  const queries = useQueryClient()
  return (key: "seen" | "skipped") => {
    mark(key)
    return gyoza.markStart(key).then((next) => {
      queries.setQueryData(["start"], next)
      return next
    }, () => undefined)
  }
}
export const useTickets = (folder: string) => useQuery({ queryKey: ["tickets", folder], queryFn: () => gyoza.tickets(folder) })
export const useThread = (id: string) => {
  const queries = useQueryClient()
  return useQuery({
    queryKey: ["thread", id],
    queryFn: async () => {
      const prev = queries.getQueryData<Thread>(["thread", id])
      const next = await gyoza.thread(id, prev?.time ?? 0)
      return next.same && prev ? prev : next
    },
    enabled: !!id,
    refetchInterval: (q) => (Date.now() / 1000 - (q.state.data?.time ?? 0) < 60 ? 3_000 : 20_000),
  })
}

export const recent = (projects: Project[] = []): Chat[] => projects.flatMap((p) => p.chats).sort((a, b) => b.time - a.time)
export const threadPath = (chat: { id: string }) => `/thread/${encodeURIComponent(chat.id)}`
/** Where chats that belong to no project are kept. */
export const isLoose = (path: string) => !path || path.endsWith("/.gyoza/chats")
export const projectName = (path: string) => (isLoose(path) ? "No project" : path.split("/").pop()!)
export const projectPath = (path: string) => `/project/${encodeURIComponent(path)}`

/** The plan to use when the person has not picked one: the last used, unless it is at its limit. */
export function usePickTool() {
  const plans = usePlans().data, limits = useLimits().data
  return (not?: Tool): Tool => {
    const signedIn = (plans ?? []).filter((p) => p.signed_in && p.tool !== "grok" && p.tool !== not).map((p) => p.tool)
    const order = [localStorage.getItem("pick:last") as Tool | null, "claude", "codex"].filter((t): t is Tool => !!t && signedIn.includes(t as Tool))
    return order.find((t) => !limits?.[t]) ?? order[0] ?? "claude"
  }
}

/** What an agent is up to, in one line. */
export function agentState(a: Agent): { text: string; tone: "busy" | "wait" | "quiet" } {
  const at = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  if (a.doing) return { text: a.doing, tone: "busy" }
  if (a.limit * 1000 > Date.now()) return { text: `At its limit until ${at(a.limit)}`, tone: "wait" }
  if (a.paused) return a.error?.startsWith("Your check: Budget reached") ? { text: "Budget reached", tone: "wait" } : { text: "Paused", tone: "quiet" }
  if (a.error) return { text: "Last turn failed", tone: "wait" }
  return { text: a.next * 1000 > Date.now() ? `Next turn at ${at(a.next)}` : "Turn is due", tone: "quiet" }
}

/** Opens a new thread in a folder with its first message. */
export function useNewThread() {
  const navigate = useNavigate()
  return (folder: string, message: Message) => navigate(threadPath({ id: `new:${crypto.randomUUID()}` }), { state: { ...message, folder } })
}

/** Opens a fork of a thread: the conversation so far, then the next message starts a new session. */
export function useForkThread() {
  const navigate = useNavigate()
  return (from: Chat, folder: string) =>
    navigate(threadPath({ id: `new:${crypto.randomUUID()}` }), { state: { forkFrom: from.id, folder, tool: from.tool } })
}

/** Starts a thread again on another tool with a summary of the old one, and links them. */
export function useHandover() {
  const startNew = useNewThread()
  return async (chat: string, folder: string, to: Tool, access: Access) => {
    const made = await gyoza.handover(chat)
    const gave = accessFor(to, access)
    startNew(folder, { tool: to, model: "", effort: "", access: gave, browser: "", own: false, from: "", without: [], off: [], text: made.text, files: [], handover: chat, title: made.title })
  }
}
