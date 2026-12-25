import type { Step } from "@/lib/gyoza"

export type Kind = "read" | "edit" | "run" | "search" | "web" | "think" | "note" | "other"
export type Line = { kind: Kind; title: string; detail: string }

const file = (path: unknown) => String(path ?? "").split("/").pop() ?? ""

/** One step of an agent's work as a short line a person can read. */
export function describe(step: Step): Line {
  if (step.t !== "tool") return { kind: step.t === "think" ? "think" : "note", title: step.text.trim().split("\n")[0], detail: step.text.trim() }
  const { name, input } = step
  const command = [input.command ?? input.cmd ?? ""].flat().join(" ")
  if (/^(bash|shell|exec|command)/i.test(name)) return { kind: "run", title: String(input.description || command.split("\n")[0]), detail: command }
  if (/^(read|view)/i.test(name)) return { kind: "read", title: `Read ${file(input.file_path ?? input.path)}`, detail: "" }
  if (/^(edit|write|multiedit|notebookedit|apply_patch|file_change)/i.test(name)) {
    const change = [input.old_string && String(input.old_string).replace(/^/gm, "- "), input.new_string && String(input.new_string).replace(/^/gm, "+ ")]
    return { kind: "edit", title: `Edited ${file(input.file_path ?? input.path) || "files"}`, detail: change.filter(Boolean).join("\n") }
  }
  if (/^(grep|glob|toolsearch)/i.test(name)) return { kind: "search", title: `Searched for ${String(input.pattern ?? input.query ?? "files")}`, detail: "" }
  if (/^web/i.test(name)) return { kind: "web", title: String(input.query ? `Searched the web for ${input.query}` : `Opened ${input.url}`), detail: "" }
  if (/^(task|agent|spawn_agent)$/i.test(name.split("__").pop() ?? name)) {
    const task = String(input.description || input.prompt || "Asked an agent")
    return { kind: "other", title: task, detail: String(input.prompt && input.prompt !== task ? input.prompt : "") }
  }
  const words = name.split("__").pop()!.replace(/[_-]+/g, " ")
  return { kind: "other", title: words[0].toUpperCase() + words.slice(1), detail: "" }
}

export const isHelper = (step: Step) =>
  step.t === "tool" && /^(task|agent|spawn_agent)$/i.test(step.name.split("__").pop() ?? step.name)

/** The tool call with this id, including one nested under a helper. */
export function findCall(steps: Step[], id?: string): Extract<Step, { t: "tool" }> | undefined {
  if (!id) return
  for (const step of steps) {
    if (step.t !== "tool") continue
    if (step.id === id) return step
    const nested = findCall(step.steps ?? [], id)
    if (nested) return nested
  }
}

/** Puts a live event on the step list: helper work under its parent call, a result on the call with the same id. */
export function place(steps: Step[], event: Step | { t: "output"; text: string; id?: string; error?: boolean; parent_tool_use_id?: string }): Step[] {
  if (event.t === "output") {
    const call = findCall(steps, event.id) ?? [...steps].reverse().find((s): s is Extract<Step, { t: "tool" }> => s.t === "tool")
    if (call) {
      call.out = event.text
      call.error = event.error
    }
    return steps
  }
  const parent = event.parent_tool_use_id ? findCall(steps, event.parent_tool_use_id) : undefined
  const next = event.t === "tool" ? { ...event, steps: event.steps ?? [] } : event
  if (parent) parent.steps = [...(parent.steps ?? []), next]
  else steps.push(next)
  return steps
}

/** The reply is what the agent wrote after its last action; everything before it is work. */
export function split(steps: Step[]) {
  const last = steps.findLastIndex((s) => s.t !== "text")
  return { work: steps.slice(0, last + 1), reply: steps.slice(last + 1).map((s) => (s.t === "tool" ? "" : s.text)).join("\n\n") }
}

export function took(ms: number) {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
