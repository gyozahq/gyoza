import { useEffect, useMemo } from "react"

import { clearHits, type Hit } from "@/lib/find"
import type { Turn } from "@/lib/gyoza"
import { split } from "@/lib/steps"

/** The message a link points at (?turn=&step=, step -1 for the request): its step is opened, scrolled to and marked. */
export function usePointedAt(path: string, at: { pathname: string; search: string }, board: React.RefObject<HTMLDivElement | null>, turns: Turn[]) {
  const search = at.pathname === path ? at.search : ""
  const asked = useMemo(() => {
    const q = new URLSearchParams(search)
    return q.has("turn") ? { turn: Number(q.get("turn")), step: Number(q.get("step")) } : undefined
  }, [search])
  const turn = asked && turns[asked.turn]
  const where: Hit["where"] = !turn || asked.step < 0 ? "request" : asked.step < split(turn.steps).work.length ? "tool" : "reply"
  const ready = !!turn
  const pointed = useMemo(() => asked && { ...asked, where, at: 0 }, [asked, where])

  useEffect(() => {
    const root = board.current
    if (!pointed || !ready || !root) return
    // Waits for the folded steps to open.
    const t = window.setTimeout(() => {
      const box = root.querySelector<HTMLElement>(`[data-turn="${pointed.turn}"]`)
      if (!box || pointed.where === "request") return box?.scrollIntoView({ block: "start" })
      // Text between steps has no line of its own, so it goes to the chapter that holds it.
      const step = box.querySelector(`[data-step="${pointed.where === "reply" ? split(turns[pointed.turn].steps).work.length : pointed.step}"]`)
        ?? [...box.querySelectorAll<HTMLElement>("[data-from]")].findLast((c) => Number(c.dataset.from) <= pointed.step)
      step?.scrollIntoView({ block: pointed.where === "reply" ? "start" : "center" })
      if (step && pointed.where === "tool" && "highlights" in CSS) {
        const range = new Range()
        range.selectNodeContents(step)
        CSS.highlights.set("find-on", new Highlight(range))
      }
    }, 300)
    return () => { window.clearTimeout(t); clearHits() }
  }, [pointed, ready, board]) // eslint-disable-line react-hooks/exhaustive-deps

  return pointed
}
