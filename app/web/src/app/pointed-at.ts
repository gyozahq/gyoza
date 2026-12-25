import { useEffect, useMemo } from "react"

import { clearHits, markHits, type Hit } from "@/lib/find"

/** The message a link points at (?turn=&step=&quote=): its turn is scrolled to, its step opened and the words marked. */
export function usePointedAt(path: string, at: { pathname: string; search: string }, board: React.RefObject<HTMLDivElement | null>, turns: number) {
  const search = at.pathname === path ? at.search : ""
  const pointed = useMemo(() => {
    const q = new URLSearchParams(search)
    if (!q.has("turn")) return undefined
    const step = Number(q.get("step"))
    const hit: Hit = { turn: Number(q.get("turn")), step, where: step < 0 ? "request" : "tool", at: 0 }
    return { hit, words: (q.get("quote") ?? "").slice(0, 30) }
  }, [search])
  const ready = !!pointed && turns > pointed.hit.turn

  useEffect(() => {
    const root = board.current
    if (!pointed || !ready || !root) return
    const turn = root.querySelector<HTMLElement>(`[data-turn="${pointed.hit.turn}"]`)
    // Waits a moment, so the folded step has opened.
    const t = window.setTimeout(() => {
      turn?.scrollIntoView({ block: "start" })
      if (pointed.words) markHits(root, pointed.words, turn, 0)?.scrollIntoView({ block: "center" })
    }, 80)
    return () => { window.clearTimeout(t); clearHits() }
  }, [pointed, ready, board])

  return pointed?.hit
}
