import { createContext } from "react"

export type Line = { kind: "add" | "del" | "same" | "hunk"; text: string; at: number; old: number }
export type FileDiff = { lines: Line[]; added: number; removed: number; binary: boolean }
export type Note = { file: string; line: number; code: string; text: string }
export type Finding = { file: string; line: number; text: string }
export type Picks = Map<string, number[] | null>
export const Selection = createContext<{ picks: Picks; pick: (file: string, block?: number) => void; blocks: Set<string> } | null>(null)
export const Findings = createContext<{ items: Finding[]; busy: boolean; remove: (item: Finding, fix: boolean) => void } | null>(null)

export type View = "unified" | "split"

const VIEW = "diff-view"
export const readView = (): View => (localStorage.getItem(VIEW) === "split" ? "split" : "unified")
export const saveView = (view: View) => localStorage.setItem(VIEW, view)

/** One `git diff` text, split by file. `at` is the line in the new file, `old` in the old. */
export function parseDiff(diff: string): Map<string, FileDiff> {
  const files = new Map<string, FileDiff>()
  for (const chunk of diff.split(/^(?=diff --git )/m).filter(Boolean)) {
    const name = (chunk.match(/^rename to (.+)$/m) ?? chunk.match(/^\+\+\+ b\/([^\t\n]+)/m) ?? chunk.match(/^diff --git a\/(.+?) b\//))?.[1]
    if (!name) continue
    const file: FileDiff = { lines: [], added: 0, removed: 0, binary: /^Binary files /m.test(chunk) }
    let at = 0
    let old = 0
    let inside = false
    for (const text of chunk.replace(/\n$/, "").split("\n")) {
      if (text.startsWith("@@")) {
        inside = true
        old = Number(text.match(/-(\d+)/)?.[1] ?? 1) - 1
        at = Number(text.match(/\+(\d+)/)?.[1] ?? 1) - 1
        file.lines.push({ kind: "hunk", text, at, old })
      } else if (inside && !text.startsWith("\\")) {
        const kind = text.startsWith("+") ? "add" : text.startsWith("-") ? "del" : "same"
        if (kind === "add") file.added++
        if (kind === "del") file.removed++
        if (kind !== "add") old++
        if (kind !== "del") at++
        file.lines.push({ kind, text, at, old })
      }
    }
    files.set(name, file)
  }
  return files
}
