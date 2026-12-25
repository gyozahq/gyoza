import { useEffect, useSyncExternalStore } from "react"
import { useLocation, useNavigate } from "react-router"

import { threadPath, useProjects } from "@/app/data"
import { runningHere } from "@/app/thread-store"
import { chatTitle, gyoza, isLive, type Chat } from "@/lib/gyoza"

export type Need = "waiting" | "failed" | "finished"
export type Prefs = { finished: boolean; failed: boolean; waiting: boolean; awake: boolean }

const PREFS = "attention-prefs"
const SEEN = "attention-seen"
const READY = "attention-ready"
const listeners = new Set<() => void>()
const told = new Set<string>() // notices already shown for this look
let prefs: Prefs = readPrefs()
let seen: Record<string, number> = readSeen()
let needs: Record<string, Need> = {}

function readPrefs(): Prefs {
  try {
    return { finished: true, failed: true, waiting: true, awake: false, ...JSON.parse(localStorage.getItem(PREFS) || "{}") }
  } catch {
    return { finished: true, failed: true, waiting: true, awake: false }
  }
}

function readSeen(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SEEN) || "{}") as Record<string, number>
  } catch {
    return {}
  }
}

function emit() {
  listeners.forEach((l) => l())
}

function saveSeen() {
  localStorage.setItem(SEEN, JSON.stringify(seen))
}

export const needWords = (need: Need) => (need === "waiting" ? "Waiting" : need === "failed" ? "Failed" : "Finished")
export const needClass = (need: Need) => (need === "waiting" ? "text-wait" : need === "failed" ? "text-destructive" : "text-good")

export function usePrefs() {
  return useSyncExternalStore(
    (on) => {
      listeners.add(on)
      return () => void listeners.delete(on)
    },
    () => prefs,
  )
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs = { ...prefs, [key]: value }
  localStorage.setItem(PREFS, JSON.stringify(prefs))
  emit()
}

export function useNeeds() {
  return useSyncExternalStore(
    (on) => {
      listeners.add(on)
      return () => void listeners.delete(on)
    },
    () => needs,
  )
}

export const needOf = (chat: Chat, open: string) => (chat.id === open ? undefined : needs[chat.id])

/** The person is looking at this thread, so it no longer needs them. */
export function lookAt(id: string, time: number) {
  if (!id || id.startsWith("new:")) return
  seen[id] = Math.max(seen[id] ?? 0, time)
  saveSeen()
  told.delete(id)
  if (needs[id]) {
    const next = { ...needs }
    delete next[id]
    needs = next
    emit()
  }
}

function kindOf(chat: Chat): Need | undefined {
  if (isLive(chat) || chat.state === "live") return
  if (chat.state === "waiting") return "waiting"
  if (chat.state === "failed") return "failed"
  if (chat.state === "done" || !chat.state) return "finished"
}

function openId(pathname: string) {
  const at = decodeURIComponent(pathname)
  return at.startsWith("/thread/") ? at.slice("/thread/".length) : ""
}

function notice(chat: Chat, need: Need) {
  if (!prefs[need] || told.has(`${chat.id}:${chat.time}:${need}`)) return
  if (document.hasFocus() && openId(location.hash.replace(/^#/, "") || "/") === chat.id) return
  told.add(`${chat.id}:${chat.time}:${need}`)
  const title = need === "waiting" ? "A thread needs an answer" : need === "failed" ? "A thread failed" : "A thread finished"
  void gyoza.notify(title, chatTitle(chat.title), chat.id)
}

/** Marks threads that finished, failed or asked something since they were last opened. */
export function watchAttention(chats: Chat[], pathname: string) {
  const open = openId(pathname)
  if (!localStorage.getItem(READY)) {
    if (!chats.length) return
    for (const c of chats) seen[c.id] = c.time
    saveSeen()
    localStorage.setItem(READY, "1")
  }
  const next: Record<string, Need> = {}
  for (const c of chats) {
    if (c.archived) continue
    if (c.id === open) {
      lookAt(c.id, c.time)
      continue
    }
    const need = kindOf(c)
    if (!need || c.time <= (seen[c.id] ?? 0)) continue
    next[c.id] = need
    notice(c, need)
  }
  const same = Object.keys(next).length === Object.keys(needs).length && Object.entries(next).every(([id, need]) => needs[id] === need)
  if (!same) {
    needs = next
    emit()
  }
}

/** Follows every thread, including runs started outside this window. */
export function Attention() {
  const projects = useProjects()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const awake = usePrefs().awake
  const chats = (projects.data ?? []).flatMap((p) => p.chats)

  useEffect(() => {
    if (projects.data) watchAttention(chats, pathname)
  }, [projects.data, chats, pathname])

  useEffect(() => gyoza.onOpenThread((id) => navigate(threadPath({ id }))), [navigate])

  useEffect(() => {
    const working = awake && (runningHere() > 0 || chats.some(isLive))
    void gyoza.keepAwake(working)
    return () => void gyoza.keepAwake(false)
  }, [awake, chats])

  return null
}
