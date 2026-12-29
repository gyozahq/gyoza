import { useSyncExternalStore } from "react"

const titles = new Map<string, string>()
const listeners = new Set<() => void>()
let version = 0

/** What a conversation pane is called: the two agents, once the page has read them. */
export const conversationTitle = (id: string) => titles.get(id) ?? "Conversation"

export function setConversationTitle(id: string, title: string) {
  if (titles.get(id) === title) return
  titles.set(id, title)
  version++
  listeners.forEach((l) => l())
}

/** Makes a component draw again when a conversation's title is learned. */
export function useConversationTitles() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => version)
}
