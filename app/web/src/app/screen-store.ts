import { useSyncExternalStore } from "react"

import { desktop } from "@/lib/gyoza"
import { loadLayout, type Tree } from "@/lib/layout"

/** A project's screen as it was left. `path` is the last address shown on it. */
export type Screen = { path: string; tree: Tree; selected?: string; filled?: boolean }

const listeners = new Set<() => void>()
const key = (name: string) => "panes:" + name

function read(raw: string | null): Screen | undefined {
  try {
    const saved = JSON.parse(raw ?? "null")
    const tree = loadLayout(saved?.tree, desktop)
    return tree ? { ...saved, tree } : undefined
  } catch { return undefined }
}

export const screenOf = (name: string) => read(localStorage.getItem(key(name)))

export function saveScreen(name: string, screen?: Screen) {
  if (screen) localStorage.setItem(key(name), JSON.stringify(screen))
  else localStorage.removeItem(key(name))
  listeners.forEach((fn) => fn())
}

const watch = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export function useScreen(name: string) {
  return read(useSyncExternalStore(watch, () => localStorage.getItem(key(name))))
}

export const screenPath = (name: string) => `/screen/${encodeURIComponent(name)}`
