import { useState } from "react"

import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export type Line = { kind: "add" | "del" | "same" | "hunk"; text: string; at: number }
export type FileDiff = { lines: Line[]; added: number; removed: number; binary: boolean }
export type Note = { file: string; line: number; code: string; text: string }

/** One `git diff` text, split by file. `at` is the line's number in the new file. */
export function parseDiff(diff: string): Map<string, FileDiff> {
  const files = new Map<string, FileDiff>()
  for (const chunk of diff.split(/^(?=diff --git )/m).filter(Boolean)) {
    const name = (chunk.match(/^rename to (.+)$/m) ?? chunk.match(/^\+\+\+ b\/([^\t\n]+)/m) ?? chunk.match(/^diff --git a\/(.+?) b\//))?.[1]
    if (!name) continue
    const file: FileDiff = { lines: [], added: 0, removed: 0, binary: /^Binary files /m.test(chunk) }
    let at = 0
    let inside = false
    for (const text of chunk.replace(/\n$/, "").split("\n")) {
      if (text.startsWith("@@")) {
        inside = true
        at = Number(text.match(/\+(\d+)/)?.[1] ?? 1) - 1
        file.lines.push({ kind: "hunk", text, at })
      } else if (inside) {
        const kind = text.startsWith("+") ? "add" : text.startsWith("-") ? "del" : "same"
        if (kind === "add") file.added++
        if (kind === "del") file.removed++
        file.lines.push({ kind, text, at: kind === "del" || text.startsWith("\\") ? at : ++at })
      }
    }
    files.set(name, file)
  }
  return files
}

/** A file's changes, coloured. Click a line to write what should change there. */
export function Diff({ file, diff, notes, onNote }: { file: string; diff: FileDiff; notes: Note[]; onNote: (n: Note) => void }) {
  const [writing, setWriting] = useState(-1)
  if (!diff.lines.length) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">{diff.binary ? "Not a text file, so there are no lines to show." : "No lines changed."}</p>
  }
  return (
    <div className="max-h-96 overflow-auto py-1 font-mono text-xs leading-5 scrollbar-thin">
      <div className="w-max min-w-full">
        {diff.lines.map((l, n) => (
          <div key={n}>
            <div
              className={cn(
                "flex pr-3 whitespace-pre",
                l.kind === "add" && "bg-good/12",
                l.kind === "del" && "bg-destructive/12",
                l.kind === "hunk" ? "text-muted-foreground" : "cursor-pointer hover:brightness-95 dark:hover:brightness-125",
              )}
              onClick={() => l.kind !== "hunk" && setWriting(n)}
            >
              <span className="w-10 shrink-0 pr-2 text-right text-muted-foreground/60 select-none">{l.kind === "add" || l.kind === "same" ? l.at : ""}</span>
              <span>{l.text || " "}</span>
            </div>
            {notes.filter((x) => x.file === file && x.line === l.at && x.code === l.text.slice(1).trim()).map((x, i) => (
              <p key={i} className="sticky left-0 max-w-sm px-3 py-1 font-sans whitespace-normal text-wait">{x.text}</p>
            ))}
            {writing === n && (
              <form
                className="sticky left-0 max-w-sm px-3 py-1 font-sans"
                onSubmit={(e) => {
                  e.preventDefault()
                  const text = String(new FormData(e.currentTarget).get("note")).trim()
                  if (text) onNote({ file, line: l.at, code: l.text.slice(1).trim(), text })
                  setWriting(-1)
                }}
              >
                <Input name="note" autoFocus autoComplete="off" placeholder="What should change here?" onKeyDown={(e) => e.key === "Escape" && setWriting(-1)} />
              </form>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
