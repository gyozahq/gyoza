import type { Tool } from "./gyoza.ts"

export type Pick =
  | { id: string; title: string; kind: "terminal" | "changes" | "file" }
  | { id: string; title: string; kind: "chat"; tool: Tool }
  | { id: string; title: string; kind: "thread"; path: string }
  | { id: string; title: string; kind: "agent"; name: string }

const ORDER: Tool[] = ["claude", "codex", "grok"]

/** What an empty half can open, in the order a person sees it. */
export function picks({
  desktop, plans, threads, agents, query,
}: {
  desktop: boolean
  plans: { tool: Tool; name: string; installed: boolean }[]
  threads: { id: string; title: string }[]
  agents: { name: string }[]
  query: string
}): Pick[] {
  const items: Pick[] = [
    ...(desktop ? [{ id: "terminal", title: "Terminal", kind: "terminal" as const }] : []),
    ...ORDER.flatMap((tool) => {
      const plan = plans.find((p) => p.tool === tool && p.installed)
      return plan ? [{ id: "chat:" + tool, title: "New " + plan.name + " chat", kind: "chat" as const, tool }] : []
    }),
    { id: "changes", title: "Changes", kind: "changes" },
    { id: "file", title: "Files", kind: "file" },
    ...threads.map((c) => ({ id: "thread:" + c.id, title: c.title, kind: "thread" as const, path: "/thread/" + encodeURIComponent(c.id) })),
    ...agents.map((a) => ({ id: "agent:" + a.name, title: a.name, kind: "agent" as const, name: a.name })),
  ]
  const q = query.trim().toLowerCase()
  return q ? items.filter((item) => item.title.toLowerCase().includes(q)) : items
}
