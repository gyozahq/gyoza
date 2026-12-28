import { usePaneFocus } from "@/app/pane-focus"
import { ArrowLeftIcon, PauseIcon, PlayIcon } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Streamdown } from "streamdown"

import { replyLinks } from "@/app/reply-links"

import { useEscape } from "@/app/shortcuts"
import { Count } from "@/app/thread-parts"
import { tone } from "@/app/thread-tone"
import type { SentTurn } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import type { Step } from "@/lib/gyoza"
import { chapters, connectorOf, describe, edited, split } from "@/lib/steps"
import { cn } from "@/lib/utils"

type Row = { kind: "+" | "-" | " " | "$"; n?: number; text: string }

/** A replaced piece of text as lines, with what stayed the same left plain. */
function change(before: string, after: string): Row[] {
  const old = before.split("\n"), next = after.split("\n")
  let top = 0
  while (top < old.length && top < next.length && old[top] === next[top]) top++
  let end = 0
  while (end < old.length - top && end < next.length - top && old[old.length - 1 - end] === next[next.length - 1 - end]) end++
  const row = (kind: Row["kind"]) => (text: string): Row => ({ kind, text })
  return [...old.slice(0, top).map(row(" ")), ...old.slice(top, old.length - end).map(row("-")), ...next.slice(top, next.length - end).map(row("+")), ...next.slice(next.length - end).map(row(" "))]
}

/** The change inside its file, as the agent last read it, or on its own when it never read that part. */
function rowsOf(step: Step, before: Step[]): Row[] {
  if (step.t !== "tool") return []
  const { input } = step
  const patch = step.patch ?? (typeof input.patch === "string" ? input.patch.split("\n") : undefined)
  if (patch) {
    let n = 0
    return patch.flatMap((l): Row[] => {
      const from = l.match(/^@@ (?:.*\+)?(\d+)/)
      if (from) { n = Number(from[1]); return [] }
      const kind = l[0] === "+" || l[0] === "-" ? l[0] : " "
      return [{ kind, n: kind === "-" || !n ? undefined : n++, text: /^[+\- ]/.test(l) ? l.slice(1) : l }]
    })
  }
  if (input.old_string !== undefined || input.new_string !== undefined) {
    const old = String(input.old_string ?? ""), rows = change(old, String(input.new_string ?? ""))
    const read = before.findLast((s) => s.t === "tool" && /^read/i.test(s.name) && s.input.file_path === input.file_path && s.out)
    const seen = read?.t === "tool" ? read.out!.split("\n").flatMap((l) => { const m = l.match(/^\s*(\d+)[\t→](.*)$/); return m ? [{ n: Number(m[1]), text: m[2] }] : [] }) : []
    const lines = old.split("\n")
    const at = old ? seen.findIndex((_, i) => lines.every((l, k) => seen[i + k]?.text === l)) : -1
    if (at < 0) return rows
    let n = seen[at].n
    const numbered = rows.map((r) => (r.kind === "-" ? r : { ...r, n: n++ }))
    const shift = n - seen[at].n - lines.length
    return [...seen.slice(0, at).map((l): Row => ({ kind: " ", ...l })), ...numbered, ...seen.slice(at + lines.length).map((l): Row => ({ kind: " ", n: l.n + shift, text: l.text }))]
  }
  if (typeof input.content === "string") return input.content.split("\n").map((text, n) => ({ kind: "+", n: n + 1, text }))
  const command = [input.command ?? input.cmd ?? ""].flat().join(" ") || (describe(step).kind === "read" ? "" : describe(step).detail.replace(step.out ?? "", "").trim())
  const out = (step.out ?? "").split("\n").map((l): Row => { const m = l.match(/^\s*(\d+)[\t→](.*)$/); return m ? { kind: " ", n: Number(m[1]), text: m[2] } : { kind: " ", text: l } })
  return [...(command ? command.split("\n").map((text): Row => ({ kind: "$", text })) : []), ...(step.out ? out : [])]
}

const SHOWN = 1500

function Sheet({ rows }: { rows: Row[] }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const el = box.current, first = el?.querySelector<HTMLElement>("[data-new]")
    if (el) el.scrollTop = first ? first.offsetTop - el.clientHeight * 0.35 : 0
  }, [rows])
  if (!rows.length) return <p className="px-6 text-sm text-muted-foreground">Nothing was printed.</p>
  return (
    <pre ref={box} className="relative min-h-0 flex-1 overflow-auto pb-6 font-mono text-[0.8125rem] leading-[1.75] scrollbar-thin">
      {rows.slice(0, SHOWN).map(({ kind, n, text }, i) => (
        <div key={i} data-new={kind === "+" || kind === "-" ? "" : undefined}
          className={cn("flex w-max min-w-full pr-6", kind === "+" ? "bg-good/15" : kind === "-" ? "bg-destructive/12 text-foreground/60" : kind === " " && "text-foreground/60")}>
          <span className={cn("w-14 shrink-0 pr-4 text-right select-none", kind === "+" ? "text-good" : kind === "-" ? "text-destructive" : "text-muted-foreground/50")}>
            {kind === "$" ? (i ? "" : "$") : n ?? (kind === "-" ? "−" : kind)}
          </span>
          {text || " "}
        </div>
      ))}
      {rows.length > SHOWN && <p className="px-6 pt-3 text-muted-foreground">{rows.length - SHOWN} more lines</p>}
    </pre>
  )
}

/** The work full size: what happened at each step, the agent's words beside it, and a timeline to replay it. */
export function Stage({ turn, title, start, running, folder, onClose, composer }: {
  turn: SentTurn; title: string; start: number; running?: boolean; folder: string; onClose: () => void; composer: React.ReactNode
}) {
  const { work, reply } = split(turn.steps)
  const parts = chapters(work)
  const all = parts.flatMap((c, chapter) => c.steps.map((s) => ({ ...s, chapter })))
  const [at, setAt] = useState(() => Math.max(0, all.findIndex((s) => s.n >= start)))
  const [play, setPlay] = useState(false)
  const playing = play && at < all.length - 1
  const count = useRef(all.length)
  useEscape(usePaneFocus(), onClose)

  // Watching the newest step of a running turn follows the work as it happens.
  useEffect(() => {
    if (running && at === count.current - 1) setAt(all.length - 1)
    count.current = all.length
  }, [running, all.length, at])
  useEffect(() => {
    if (!playing) return
    const t = setTimeout(() => {
      const next = at + 1
      setAt(next)
      if (next >= all.length - 1) setPlay(false)
    }, 700)
    return () => clearTimeout(t)
  }, [playing, at, all.length])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const box = (e.target as Element).closest<HTMLInputElement>("input,textarea")
      if (box?.value || e.metaKey || e.ctrlKey || e.altKey) return
      const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
      if (dir) { e.preventDefault(); setPlay(false); setAt((n) => Math.min(all.length - 1, Math.max(0, n + dir))) }
    }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [all.length])

  const here = all[Math.min(at, all.length - 1)]
  const step = here?.step
  const out = step?.t === "tool" ? step.out : undefined
  const rows = useMemo(() => (step ? rowsOf(step, work.slice(0, here.n)) : []), [step, out]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!step) return null
  const line = describe(step)
  const path = step.t === "tool" ? String(step.input.file_path ?? step.input.path ?? "") : ""
  const inFolder = path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path
  const sum = line.kind === "edit" ? edited([step])[0] : undefined
  const jump = (n: number) => { setPlay(false); setAt(n) }

  return (
    <div className="@container flex h-full gap-3 p-3 pt-11 duration-300 animate-in fade-in zoom-in-[0.985]">
      <aside className="hidden w-[22.5rem] shrink-0 flex-col gap-3 @4xl:flex">
        <div className="min-h-0 flex-1 overflow-y-auto pr-1 pb-6 scrollbar-none [mask-image:linear-gradient(#000_calc(100%-2.5rem),transparent)]">
          <Button variant="ghost" size="sm" className="-ml-1 text-muted-foreground" onClick={onClose}><ArrowLeftIcon /> Thread</Button>
          <h1 className="mt-2 line-clamp-3 px-2 text-xl leading-tight font-semibold tracking-tight text-balance">{title.replace(/^[A-Z]+-\d+: /, "")}</h1>
          <ol className="mt-4 flex flex-col gap-0.5">
            {parts.map((c, n) => c.steps.length > 0 && (
              <li key={c.from}>
                <button type="button" aria-current={n === here.chapter || undefined} onClick={() => jump(all.findIndex((s) => s.chapter === n))}
                  className={cn("relative w-full rounded-xl px-3 py-2 text-left text-sm leading-snug transition-colors hover:bg-muted",
                    n === here.chapter ? "bg-muted before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-full before:bg-yuzu" : "text-muted-foreground")}>
                  <span className={n === here.chapter ? "" : "line-clamp-1"}>{c.title}</span>
                </button>
              </li>
            ))}
          </ol>
          {reply && <Streamdown components={replyLinks} className="mt-4 px-3 text-sm leading-relaxed">{reply}</Streamdown>}
        </div>
        {composer}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <section className="glass-thick flex min-h-0 flex-1 flex-col overflow-hidden rounded-3xl">
          <div className="flex items-end justify-between gap-6 px-6 pt-5 pb-4">
            <div className="min-w-0">
              <p className="truncate text-sm text-muted-foreground">{path ? inFolder.replace(/\/?[^/]*$/, "") || "This folder" : line.kind === "run" ? "Command" : "Step"}</p>
              <h2 className="mt-0.5 truncate text-xl font-semibold tracking-tight">{path ? path.split("/").pop() : line.title}</h2>
              {step.t === "tool" && connectorOf(step) && <p className="mt-1 text-xs text-muted-foreground">{connectorOf(step)}</p>}
            </div>
            <span className="shrink-0 text-sm">{step.t === "tool" && step.error ? <span className="text-destructive">Failed</span> : sum && <Count {...sum} />}</span>
            <Button variant="ghost" size="sm" className="shrink-0 @4xl:hidden" onClick={onClose}>Back</Button>
          </div>
          <Sheet rows={rows} />
        </section>
        <div className="glass-card flex items-center gap-4 rounded-2xl px-3.5 py-2.5">
          <Button size="icon" aria-label={playing ? "Pause" : "Replay"} className="rounded-full bg-yuzu text-black hover:bg-yuzu/85"
            onClick={() => { if (!playing && at >= all.length - 1) setAt(0); setPlay(!playing) }}>{playing ? <PauseIcon className="fill-current" /> : <PlayIcon className="translate-x-px fill-current" />}</Button>
          <div className="flex h-9 min-w-0 flex-1 items-end" role="group" aria-label="Every step">
            {all.map(({ step: s, chapter }, n) => {
              const { kind, title: said } = describe(s)
              return (
                <button key={n} type="button" aria-label={said} title={said} onClick={() => jump(n)} className={cn("group flex h-full min-w-0 flex-1 items-end justify-center", n > 0 && all.length < 120 && all[n - 1].chapter !== chapter && "ml-2")}>
                  <i className={cn("max-w-full rounded-full transition-[height,opacity] duration-150 group-hover:h-8", n === at ? "h-9 w-1.5" : cn("w-1", kind === "edit" ? "h-6" : kind === "run" ? "h-4" : "h-2"), tone(s), n > at && "opacity-40")} />
                </button>
              )
            })}
          </div>
          <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{Math.min(at, all.length - 1) + 1} of {all.length}</span>
        </div>
      </div>
    </div>
  )
}
