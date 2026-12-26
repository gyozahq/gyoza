import type { Step, Turn } from "@/lib/gyoza"
import { describe } from "./steps.ts"

export type Hit = { turn: number; where: "request" | "reply" | "work" | "tool"; step: number; at: number }

const plain = (v: unknown): string => {
  if (typeof v === "string") return v
  if (Array.isArray(v)) return v.map(plain).join(" ")
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    for (const key of ["command", "cmd", "file_path", "path", "pattern", "query", "url", "description"])
      if (o[key]) return plain(o[key])
    return Object.values(o).filter((x) => x != null && x !== "").map(plain).join(" ")
  }
  return v == null ? "" : String(v)
}

/** All the text of a tool call, with a helper's own steps. */
const toolText = (s: Step): string => s.t !== "tool" ? s.text
  : [s.name, s.connector, describe(s).title, plain(s.input), s.out, ...(s.patch ?? []), ...(s.steps ?? []).map(toolText)].filter(Boolean).join("\n")

/** Searchable bits of one turn: the request, the reply, and each tool call or work note. */
export function pieces(turn: Turn) {
  const steps = turn.steps ?? []
  const last = steps.findLastIndex((s) => s.t === "text")
  const out: { where: Hit["where"]; text: string; step: number }[] = [{ where: "request", text: turn.request || "", step: -1 }]
  steps.forEach((s: Step, i) => {
    if (s.t === "text" && i === last) out.push({ where: "reply", text: s.text || "", step: i })
    else if (s.t !== "tool") out.push({ where: "work", text: s.text || "", step: i })
    else out.push({ where: "tool", text: toolText(s), step: i })
  })
  return out
}

/** Every occurrence of `query` in a loaded thread, including collapsed tool calls. */
export function matches(turns: Turn[], query: string): Hit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const found: Hit[] = []
  turns.forEach((turn, n) => {
    for (const bit of pieces(turn)) {
      const hay = bit.text.toLowerCase()
      for (let i = 0, at; (at = hay.indexOf(q, i)) >= 0; i = at + q.length)
        found.push({ turn: n, where: bit.where, step: bit.step, at })
    }
  })
  return found
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** How well typed text matches the starts of words: 0 is best, -1 is no match. */
export function rank(query: string, label: string, note = "") {
  const typed = words(query)
  const starts = (of: string[]) => typed.every((t) => of.some((w) => w.startsWith(t)))
  if (!starts(words(`${label} ${note}`))) return -1
  if (label.toLowerCase().startsWith(query.trim().toLowerCase())) return 0
  return starts(words(label)) ? 1 : 2
}

export function replyMarkdown(turn: Turn) {
  const last = [...(turn.steps ?? [])].reverse().find((s) => s.t === "text")
  return last && last.t === "text" ? last.text : ""
}

/** Paints every match in `root` without touching the page's elements, and returns where the open match is. */
export function markHits(root: HTMLElement, query: string, turn: HTMLElement | null, nth: number) {
  const q = query.trim().toLowerCase()
  if (!q || !("highlights" in CSS)) return
  const all: Range[] = [], here: Range[] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.parentElement?.closest("[data-copy-reply]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  while (walk.nextNode()) {
    const node = walk.currentNode, text = (node.nodeValue ?? "").toLowerCase()
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
      const range = new Range()
      range.setStart(node, i)
      range.setEnd(node, i + q.length)
      all.push(range)
      if (turn?.contains(node)) here.push(range)
    }
  }
  const on = here[nth] ?? here[0]
  CSS.highlights.set("find", new Highlight(...all))
  if (on) CSS.highlights.set("find-on", new Highlight(on))
  return on?.startContainer.parentElement
}

export function clearHits() {
  if (!("highlights" in CSS)) return
  CSS.highlights.delete("find")
  CSS.highlights.delete("find-on")
}
