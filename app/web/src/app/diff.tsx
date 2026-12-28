import { createContext, useContext, useEffect, useMemo, useState } from "react"

import { useEscape } from "@/app/shortcuts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { paint, type Token } from "@/lib/highlight"
import { cn } from "@/lib/utils"

export type Line = { kind: "add" | "del" | "same" | "hunk"; text: string; at: number; old: number }
export type FileDiff = { lines: Line[]; added: number; removed: number; binary: boolean }
export type Note = { file: string; line: number; code: string; text: string }
export type Finding = { file: string; line: number; text: string }
export type Picks = Map<string, number[] | null>
export const Selection = createContext<{ picks: Picks; pick: (file: string, block?: number) => void; blocks: Set<string> } | null>(null)
export const Findings = createContext<{ items: Finding[]; busy: boolean; remove: (item: Finding, fix: boolean) => void } | null>(null)

export function FindingRow({ item }: { item: Finding }) {
  const review = useContext(Findings)
  if (!review) return null
  return (
    <div className="sticky left-0 max-w-sm px-3 py-1 font-sans whitespace-normal">
      <p className="text-wait">{item.text}</p>
      <Button size="sm" variant="outline" disabled={review.busy} onClick={() => review.remove(item, true)}>Fix</Button>
      <Button size="sm" variant="ghost" onClick={() => review.remove(item, false)}>Dismiss</Button>
    </div>
  )
}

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

type Gap = { kind: "gap"; fromOld: number; fromNew: number; count: number }
type Row = Line | Gap

/** Diff lines with a gap wherever Git left unchanged lines out. */
function withGaps(lines: Line[], total: number): Row[] {
  // A deleted or emptied file has no new side, so nothing is left out.
  if (lines.some((l) => l.kind === "hunk" && /\+0,0 /.test(l.text))) return lines
  const rows: Row[] = []
  let old = 0
  let at = 0
  for (const line of lines) {
    if (line.kind === "hunk") {
      const nextOld = Number(line.text.match(/-(\d+)/)?.[1] ?? 1)
      const nextNew = Number(line.text.match(/\+(\d+)/)?.[1] ?? 1)
      const skip = Math.max(0, nextNew - at - 1)
      if (skip) rows.push({ kind: "gap", fromOld: old + 1, fromNew: at + 1, count: skip })
      old = nextOld - 1
      at = nextNew - 1
    } else if (line.kind !== "del") {
      at = line.at
      if (line.kind === "same") old = line.old
    } else old = line.old
    rows.push(line)
  }
  if (total > at) rows.push({ kind: "gap", fromOld: old + 1, fromNew: at + 1, count: total - at })
  return rows
}

const words = (text: string) => text.match(/\s+|[^\s]+/g) ?? [text]

/** Which words in `now` are not in `was`, by the longest shared run of words. */
function changedWords(was: string, now: string): boolean[] {
  const a = words(was)
  const b = words(now)
  const dp = Array.from({ length: a.length + 1 }, () => Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const keep = Array<boolean>(b.length).fill(false)
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { keep[j] = true; i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return keep.map((same) => !same)
}

function paintLine(text: string, tokens: Token[] | undefined, marks?: boolean[]) {
  const body = text.slice(1)
  if (!tokens?.length) {
    if (!marks) return body || " "
    return words(body).map((w, n) => <span key={n} className={marks[n] ? "rounded-sm bg-foreground/15" : undefined}>{w}</span>)
  }
  if (!marks) return tokens.map((t, n) => <span key={n} style={t.color ? { color: t.color } : undefined}>{t.text}</span>)
  let offset = 0
  const ranges: [number, number][] = []
  for (const [n, span] of words(body).entries()) {
    const start = offset
    offset += span.length
    if (marks[n]) ranges.push([start, offset])
  }
  const hit = (from: number, to: number) => ranges.some(([a, b]) => from < b && to > a)
  let at = 0
  return tokens.map((t, n) => {
    const from = at
    at += t.text.length
    return <span key={n} className={hit(from, at) ? "rounded-sm bg-foreground/15" : undefined} style={t.color ? { color: t.color } : undefined}>{t.text}</span>
  })
}

function nearMarks(line: Line, other?: Row) {
  if (!other || other.kind === "gap" || other.kind === "hunk" || other.kind === "same" || other.kind === line.kind) return undefined
  return changedWords(other.text.slice(1), line.text.slice(1))
}

function Mark({ kind }: { kind: Line["kind"] }) {
  return <span className="w-4 shrink-0 text-center text-muted-foreground select-none">{kind === "add" ? "+" : kind === "del" ? "−" : " "}</span>
}

function Num({ n }: { n: number | "" }) {
  return <span className="w-10 shrink-0 pr-2 text-right text-muted-foreground/60 select-none">{n}</span>
}

/** A file's changes, coloured. Click a line to write what should change there. */
export function Diff({ file, diff, notes, onNote, view, source }: {
  file: string
  diff: FileDiff
  notes: Note[]
  onNote: (n: Note) => void
  view: View
  source?: string
}) {
  const review = useContext(Findings)
  const [writing, setWriting] = useState(-1)
  const [open, setOpen] = useState<Record<number, boolean>>({})
  const [colour, setColour] = useState<Token[][]>()
  const dark = document.documentElement.classList.contains("dark")
  const fileLines = source?.replace(/\n$/, "").split("\n")
  const rows = useMemo(() => withGaps(diff.lines, fileLines?.length ?? 0), [diff.lines, fileLines?.length])

  useEffect(() => {
    const text = diff.lines.filter((l) => l.kind !== "hunk").map((l) => l.text.slice(1)).join("\n")
    let live = true
    void paint(text, file, dark).then((tokens) => { if (live) setColour(tokens) })
    return () => { live = false }
  }, [diff.lines, file, dark])

  const tokenAt = (line: Line) => {
    if (!colour) return undefined
    const n = diff.lines.filter((l) => l.kind !== "hunk").indexOf(line)
    return n >= 0 ? colour[n] : undefined
  }

  if (!diff.lines.length) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">{diff.binary ? "Not a text file, so there are no lines to show." : "No lines changed."}</p>
  }

  const shown: { row: Row; at: number }[] = []
  for (let n = 0; n < rows.length; n++) {
    const row = rows[n]
    if (row.kind === "gap" && open[n] && fileLines) {
      for (let i = 0; i < row.count; i++) {
        shown.push({ row: { kind: "same", text: ` ${fileLines[row.fromNew + i - 1] ?? ""}`, at: row.fromNew + i, old: row.fromOld + i }, at: n })
      }
    } else shown.push({ row, at: n })
  }

  const pairs = view === "split" ? pair(shown.map((s) => s.row), shown.map((s) => s.at)) : null
  const noteFor = (line: Line) => notes.filter((x) => x.file === file && x.line === line.at && x.code === line.text.slice(1).trim())

  const hunks = diff.lines.filter((l) => l.kind === "hunk")
  const findings = (line?: Line) => line && line.kind !== "del" && review?.items
    .filter((item) => item.file === file && item.line === line.at)
    .map((item, i) => <FindingRow key={i} item={item} />)

  const write = (n: number, line: Line) => line.kind !== "hunk" && setWriting(n)

  return (
    <div className="max-h-[min(40rem,70vh)] overflow-auto py-1 font-mono text-xs leading-5 scrollbar-thin">
      <div className="w-max min-w-full">
        {pairs
          ? pairs.map((pairRow, n) => (
            <div key={n}>
              {pairRow.hunk && <Hunk file={file} line={pairRow.hunk} index={hunks.indexOf(pairRow.hunk)} />}
              {pairRow.gap && <GapRow gap={pairRow.gap} open={!!open[pairRow.gapAt!]} onOpen={() => setOpen({ ...open, [pairRow.gapAt!]: true })} />}
              {(pairRow.left || pairRow.right) && (
                <div className="flex">
                  <Half line={pairRow.left} side="old" tokens={pairRow.left ? tokenAt(pairRow.left) : undefined} marks={pairRow.leftMarks} onClick={() => pairRow.left && write(n, pairRow.left)} />
                  <Half line={pairRow.right} side="new" tokens={pairRow.right ? tokenAt(pairRow.right) : undefined} marks={pairRow.rightMarks} onClick={() => pairRow.right && write(n, pairRow.right)} />
                </div>
              )}
              {(pairRow.left ?? pairRow.right) && noteFor((pairRow.right ?? pairRow.left)!).map((x, i) => (
                <p key={i} className="sticky left-0 max-w-sm px-3 py-1 font-sans whitespace-normal text-wait">{x.text}</p>
              ))}
              {findings(pairRow.right)}
              {writing === n && (pairRow.right ?? pairRow.left) && <NoteBox line={(pairRow.right ?? pairRow.left)!} file={file} onNote={onNote} onClose={() => setWriting(-1)} />}
            </div>
          ))
          : shown.map(({ row, at }, n) => {
            if (row.kind === "gap") {
              return <GapRow key={n} gap={row} open={!!open[at]} onOpen={() => setOpen({ ...open, [at]: true })} />
            }
            if (row.kind === "hunk") return <Hunk key={n} file={file} line={row} index={hunks.indexOf(row)} />
            const mate = row.kind === "del" ? shown[n + 1]?.row : row.kind === "add" ? shown[n - 1]?.row : undefined
            return (
              <div key={n}>
                <div
                  className={cn(
                    "flex pr-3 whitespace-pre",
                    row.kind === "add" && "bg-good/12",
                    row.kind === "del" && "bg-destructive/12",
                    "cursor-pointer hover:brightness-95 dark:hover:brightness-125",
                  )}
                  onClick={() => write(n, row)}
                >
                  <Num n={row.kind === "add" ? "" : row.old} />
                  <Num n={row.kind === "del" ? "" : row.at} />
                  <Mark kind={row.kind} />
                  <span>{paintLine(row.text, tokenAt(row), nearMarks(row, mate))}</span>
                </div>
                {noteFor(row).map((x, i) => (
                  <p key={i} className="sticky left-0 max-w-sm px-3 py-1 font-sans whitespace-normal text-wait">{x.text}</p>
                ))}
                {findings(row)}
                {writing === n && <NoteBox line={row} file={file} onNote={onNote} onClose={() => setWriting(-1)} />}
              </div>
            )
          })}
      </div>
    </div>
  )
}

function Hunk({ file, line, index }: { file: string; line: Line; index: number }) {
  const selection = useContext(Selection)
  const picked = selection?.picks.get(file)
  return (
    <div className="flex items-center gap-2 bg-muted/60 px-3 py-0.5 text-muted-foreground">
      {selection?.blocks.has(file) && (
        <input type="checkbox" aria-label={`Select block ${index + 1} in ${file}`} checked={picked === null || !!picked?.includes(index)}
          onChange={() => selection.pick(file, index)} />
      )}
      {line.text}
    </div>
  )
}

function GapRow({ gap, open, onOpen }: { gap: Gap; open: boolean; onOpen: () => void }) {
  if (open) return null
  return (
    <button type="button" className="flex w-full px-3 py-0.5 text-left text-muted-foreground hover:bg-muted" onClick={onOpen}>
      {gap.count} unchanged {gap.count === 1 ? "line" : "lines"}
    </button>
  )
}

function Half({ line, side, tokens, marks, onClick }: {
  line?: Line; side: "old" | "new"; tokens?: Token[]; marks?: boolean[]; onClick: () => void
}) {
  if (!line) return <div className="min-w-64 flex-1 bg-muted/30" />
  return (
    <div
      className={cn(
        "flex min-w-64 flex-1 cursor-pointer pr-3 whitespace-pre hover:brightness-95 dark:hover:brightness-125",
        line.kind === "add" && "bg-good/12",
        line.kind === "del" && "bg-destructive/12",
        side === "old" && "border-r",
      )}
      onClick={onClick}
    >
      <Num n={side === "old" ? (line.kind === "add" ? "" : line.old) : (line.kind === "del" ? "" : line.at)} />
      <Mark kind={line.kind === "same" ? "same" : line.kind} />
      <span>{paintLine(line.text, tokens, marks)}</span>
    </div>
  )
}

function NoteBox({ line, file, onNote, onClose }: { line: Line; file: string; onNote: (n: Note) => void; onClose: () => void }) {
  useEscape(true, onClose)
  return (
    <form
      className="sticky left-0 max-w-sm px-3 py-1 font-sans"
      onSubmit={(e) => {
        e.preventDefault()
        const text = String(new FormData(e.currentTarget).get("note")).trim()
        if (text) onNote({ file, line: line.at, code: line.text.slice(1).trim(), text })
        onClose()
      }}
    >
      <Input name="note" autoFocus autoComplete="off" placeholder="What should change here?" onKeyDown={(e) => e.key === "Escape" && onClose()} />
    </form>
  )
}

type Pair = { hunk?: Line; gap?: Gap; gapAt?: number; left?: Line; right?: Line; leftMarks?: boolean[]; rightMarks?: boolean[] }

function pair(rows: Row[], gapAt: number[]): Pair[] {
  const out: Pair[] = []
  for (let n = 0; n < rows.length; n++) {
    const row = rows[n]
    if (row.kind === "hunk") { out.push({ hunk: row }); continue }
    if (row.kind === "gap") { out.push({ gap: row, gapAt: gapAt[n] }); continue }
    if (row.kind === "same") { out.push({ left: row, right: row }); continue }
    if (row.kind === "del") {
      const next = rows[n + 1]
      if (next && next.kind === "add") {
        out.push({
          left: row, right: next,
          leftMarks: changedWords(next.text.slice(1), row.text.slice(1)),
          rightMarks: changedWords(row.text.slice(1), next.text.slice(1)),
        })
        n++
      } else out.push({ left: row })
      continue
    }
    out.push({ right: row })
  }
  return out
}

/** A file's text in a plain monospace box, with Save and Cancel. */
export function Editor({ text, busy, onSave, onClose }: {
  text: string; busy: boolean; onSave: (text: string) => Promise<void>; onClose: () => void
}) {
  const [value, setValue] = useState(text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const save = async () => {
    if (busy || saving) return
    setSaving(true)
    setError("")
    try {
      await onSave(value)
      onClose()
    } catch (problem) {
      setError(String(problem).replace(/^Error: /, ""))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="flex flex-col gap-2 p-3">
      <textarea
        aria-label="File contents"
        className="max-h-[min(40rem,70vh)] min-h-64 w-full resize-y rounded-lg border border-input bg-transparent p-2.5 font-mono text-xs leading-5 outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 dark:bg-input/30"
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        disabled={busy || saving}
      />
      {busy && <p className="text-xs text-muted-foreground">Stop the agent to edit files.</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy || saving} onClick={() => void save()}>{saving && <Spinner />} Save</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  )
}
