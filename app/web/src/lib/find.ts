import type { Step, Turn } from "@/lib/gyoza"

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

/** Searchable bits of one turn: the request, the reply, and each tool call or work note. */
export function pieces(turn: Turn) {
  const steps = turn.steps ?? []
  const last = steps.findLastIndex((s) => s.t === "text")
  const out: { where: Hit["where"]; text: string; step: number }[] = [{ where: "request", text: turn.request || "", step: -1 }]
  steps.forEach((s: Step, i) => {
    if (s.t === "text" && i === last) out.push({ where: "reply", text: s.text || "", step: i })
    else if (s.t !== "tool") out.push({ where: "work", text: s.text || "", step: i })
    else {
      const extra = s as Step & { out?: string; patch?: string[] }
      const text = [s.name, plain(s.input), extra.out || "", (extra.patch || []).join("\n")].filter(Boolean).join("\n")
      out.push({ where: "tool", text, step: i })
    }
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

export function replyMarkdown(turn: Turn) {
  const last = [...(turn.steps ?? [])].reverse().find((s) => s.t === "text")
  return last && last.t === "text" ? last.text : ""
}

/** Marks every match in `root` and returns the mark elements in order. */
export function markHits(root: HTMLElement, query: string) {
  const q = query.trim()
  if (!q) return [] as HTMLElement[]
  const hits: HTMLElement[] = []
  const low = q.toLowerCase()
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.parentElement?.closest("mark.hit, button, [data-copy-reply]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  const nodes: Text[] = []
  while (walk.nextNode()) nodes.push(walk.currentNode as Text)
  for (const node of nodes) {
    const text = node.nodeValue ?? "", hay = text.toLowerCase()
    let start = 0, last = 0, frag: DocumentFragment | null = null, i: number
    while ((i = hay.indexOf(low, start)) >= 0) {
      frag ??= document.createDocumentFragment()
      if (i > last) frag.append(text.slice(last, i))
      const mark = document.createElement("mark")
      mark.className = "hit rounded-sm bg-wait/30 text-inherit"
      mark.textContent = text.slice(i, i + q.length)
      frag.append(mark)
      hits.push(mark)
      last = start = i + q.length
    }
    if (frag) {
      if (last < text.length) frag.append(text.slice(last))
      node.replaceWith(frag)
    }
  }
  return hits
}

export function clearHits(root: HTMLElement) {
  root.querySelectorAll("mark.hit").forEach((m) => m.replaceWith(...m.childNodes))
  root.normalize()
}
