import { ChevronRightIcon, PauseIcon, PlayIcon } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Streamdown } from "streamdown"

import { Composer } from "@/app/composer"
import { useThread } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { cn } from "@/lib/utils"
import type { Step, Turn } from "@/lib/gyoza"
import { describe, edited, split, took, type Kind } from "@/lib/steps"

type Chapter = { title: string; more: string; steps: Step[]; from: number }
const TONE: Record<Kind, string> = {
  edit: "bg-yuzu", run: "bg-foreground/70", read: "bg-foreground/25", search: "bg-foreground/25", web: "bg-foreground/25", think: "bg-foreground/15", note: "bg-foreground/15", other: "bg-foreground/15",
}
const name = (path: string) => path.split("/").pop()!
const plain = (s: string) => s.replace(/[*`]/g, "")

/** What the agent said before each stretch of work heads the steps that follow it. */
function chapters(work: Step[]): Chapter[] {
  const out: Chapter[] = []
  work.forEach((step, n) => {
    if (step.t === "text") {
      const [title, ...rest] = plain(step.text.trim()).split(/(?<=[.!?])\s+(?=[A-Z])/)
      out.push({ title: title.replace(/[.:]$/, ""), more: rest.join(" "), steps: [], from: n })
    } else if (step.t === "tool") {
      if (!out.length) out.push({ title: "Getting started", more: "", steps: [], from: n })
      out.at(-1)!.steps.push(step)
    }
  })
  return out.filter((c) => c.steps.length)
}

function useTurn(id: string, at: number) {
  const thread = useThread(id)
  const turn = thread.data?.turns[at]
  return useMemo(() => {
    if (!turn) return null
    const { work, reply } = split(turn.steps)
    const files = edited(work)
    const [head, ...body] = turn.request.trim().split("\n")
    return { turn, work, reply, files, parts: chapters(work), title: head.replace(/^[A-Z]+-\d+: /, ""), ask: body.join(" ").trim(),
      added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) }
  }, [turn])
}
type Data = NonNullable<ReturnType<typeof useTurn>>

const Count = ({ added, removed }: { added: number; removed: number }) => (
  <span className="tabular-nums"><span className="text-good">+{added}</span> <span className="text-destructive">−{removed}</span></span>
)

/** One thin mark for every step: tall yuzu for an edit, tall for a command, short for reading. */
function Marks({ steps }: { steps: Step[] }) {
  return (
    <span className="flex h-4 items-end gap-[3px]">
      {steps.map((s, n) => { const { kind } = describe(s); return <i key={n} className={cn("w-[3px] rounded-full", kind === "edit" ? "h-4" : kind === "run" ? "h-3" : "h-1.5", s.t === "tool" && s.error ? "bg-destructive" : TONE[kind])} /> })}
    </span>
  )
}

function Lines({ step, className }: { step: Step; className?: string }) {
  if (step.t !== "tool") return null
  const { input } = step
  const edit = input.old_string !== undefined || input.new_string !== undefined
  const rows = edit
    ? [...String(input.old_string ?? "").split("\n").map((l) => ["-", l]), ...String(input.new_string ?? "").split("\n").map((l) => ["+", l])]
    : [...String(input.command ?? input.content ?? "").split("\n").map((l) => ["$", l]), ...String(step.out ?? "").split("\n").map((l) => [" ", l])]
  const same = edit ? new Set(rows.filter(([k]) => k === "-").map(([, l]) => l).filter((l) => rows.some(([k, m]) => k === "+" && m === l))) : new Set<string>()
  const shown = edit ? rows.filter(([k, l]) => !(k === "-" && same.has(l))).map(([k, l]) => [same.has(l) ? " " : k, l]) : rows
  return (
    <pre className={cn("overflow-auto font-mono leading-[1.75] scrollbar-thin", className)}>
      {shown.slice(0, 400).map(([k, l], n) => (
        <div key={n} className={cn("flex min-w-max px-5", k === "+" && "bg-good/12", k === "-" && "bg-destructive/12 text-foreground/60", k === " " && "text-muted-foreground")}>
          <span className={cn("w-5 shrink-0 select-none", k === "+" ? "text-good" : k === "-" ? "text-destructive" : "text-muted-foreground/60")}>{k === "$" && n && !l ? "" : k}</span>{l || " "}
        </div>
      ))}
    </pre>
  )
}

/** The change inside the file, as the agent last read it. Null when it never read that part. */
function inFile(step: Step, before: Step[]) {
  if (step.t !== "tool" || step.input.old_string === undefined) return null
  const read = before.findLast((s) => s.t === "tool" && s.name === "Read" && s.input.file_path === step.input.file_path && s.out)
  if (read?.t !== "tool") return null
  const rows = read.out!.split("\n").map((l) => l.match(/^\s*(\d+)[\t→](.*)$/)).filter((m) => !!m).map((m) => ({ n: Number(m[1]), text: m[2] }))
  const old = String(step.input.old_string).split("\n"), next = String(step.input.new_string).split("\n")
  const at = rows.findIndex((_, i) => old.every((l, k) => rows[i + k]?.text === l))
  if (at < 0) return null
  const line = (kind: string, n: number, text: string) => ({ kind, n, text })
  return [
    ...rows.slice(0, at).map((l) => line(" ", l.n, l.text)),
    ...old.filter((l) => !next.includes(l)).map((l) => line("-", 0, l)),
    ...next.map((l, k) => line(old.includes(l) ? " " : "+", rows[at].n + k, l)),
    ...rows.slice(at + old.length).map((l) => line(" ", l.n + next.length - old.length, l.text)),
  ]
}

function FileView({ rows }: { rows: NonNullable<ReturnType<typeof inFile>> }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => { const el = box.current?.querySelector<HTMLElement>("[data-new]"); if (el && box.current) box.current.scrollTop = el.offsetTop - box.current.clientHeight * 0.38 }, [rows])
  return (
    <pre ref={box} className="relative min-h-0 flex-1 overflow-auto pb-6 font-mono text-[13.5px] leading-[1.75] scrollbar-thin">
      {rows.map(({ kind, n, text }, i) => (
        <div key={i} data-new={kind === "+" || kind === "-" ? "" : undefined} className={cn("flex min-w-max pr-6", kind === "+" ? "bg-good/15" : kind === "-" ? "bg-destructive/12 text-foreground/60" : "text-foreground/55")}>
          <span className={cn("w-16 shrink-0 pr-5 text-right select-none", kind === "+" ? "text-good" : kind === "-" ? "text-destructive" : "text-muted-foreground/50")}>{kind === "-" ? "−" : n}</span>{text || " "}
        </div>
      ))}
    </pre>
  )
}

const Box = ({ id, turn }: { id: string; turn: Turn }) => <Composer placeholder="Reply" thread={`look:${id}`} tool="claude" folder={turn.cwd} chat="" onSend={() => {}} onReview={() => {}} />

/** A: the answer first and large, then how it got there. */
function Story({ d, id }: { d: Data; id: string }) {
  const [open, setOpen] = useState(-1)
  const [all, setAll] = useState(false)
  const [lead, ...rest] = d.reply.split(/\n\n/)
  return (
    <div className="relative h-full">
      <div className="h-full overflow-y-auto scrollbar-none [mask-image:linear-gradient(transparent,#000_4rem,#000_calc(100%-13rem),transparent_calc(100%-6rem))]">
        <article className="mx-auto w-full max-w-[52rem] px-8 pt-14 pb-56">
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><ToolLogo tool="claude" className="size-4" /> Claude <span>·</span> {took(d.turn.ms ?? 0)} <span>·</span> {d.files.length} files <Count added={d.added} removed={d.removed} /></p>
          <h1 className="mt-3 text-[2.5rem] leading-[1.1] font-semibold tracking-[-0.03em]">{d.title}</h1>
          <p className="mt-4 line-clamp-1 text-[17px] leading-relaxed text-muted-foreground">{plain(d.ask)}</p>

          <section className="glass-card mt-8 rounded-[1.75rem] p-7">
            <Streamdown className="text-[21px] leading-[1.45] font-medium tracking-[-0.01em] text-pretty">{lead}</Streamdown>
            {all && <Streamdown className="mt-5 text-[15px] leading-relaxed text-foreground/75">{rest.join("\n\n")}</Streamdown>}
            <button type="button" onClick={() => setAll(!all)} className="mt-3 text-[15px] text-muted-foreground transition hover:text-foreground">{all ? "Show less" : "Read the full answer"}</button>
            <div className="mt-6 flex gap-2 overflow-x-auto scrollbar-none">
              {d.files.slice(0, 5).map((f) => (
                <button key={f.path} type="button" className="shrink-0 rounded-2xl bg-muted px-4 py-2.5 text-left text-sm transition hover:bg-accent">
                  <span className="block font-medium">{name(f.path)}</span><span className="text-xs"><Count {...f} /></span>
                </button>
              ))}
            </div>
          </section>

          <h2 className="mt-10 mb-2 text-xl font-semibold tracking-tight">How it got there</h2>
          <ol className="-mx-4">
            {d.parts.map((c, n) => (
              <li key={n}>
                <button type="button" onClick={() => setOpen(open === n ? -1 : n)} className="group flex w-full items-center gap-6 rounded-2xl px-4 py-2.5 text-left transition hover:bg-muted">
                  <span className="min-w-0 flex-1"><span className="line-clamp-1 text-[16px] leading-snug">{c.title}</span>{open === n && c.more && <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{c.more}</span>}</span>
                  <Marks steps={c.steps} />
                  <ChevronRightIcon className={cn("size-4 text-muted-foreground transition-transform", open === n && "rotate-90")} />
                </button>
                {open === n && c.steps.map((s, m) => <p key={m} className="px-8 py-1 text-sm text-muted-foreground">{describe(s).title}</p>)}
              </li>
            ))}
          </ol>
        </article>
      </div>
      <div className="absolute inset-x-0 bottom-6 mx-auto w-full max-w-[52rem] px-8"><Box id={id} turn={d.turn} /></div>
    </div>
  )
}

/** B: the work fills the window, the talk sits beside it, and a timeline replays every step. */
function Stage({ d, id }: { d: Data; id: string }) {
  const all = d.parts.flatMap((c, chapter) => c.steps.map((step) => ({ step, chapter })))
  const [at, setAt] = useState(() => { const n = all.findIndex(({ step }) => step.t === "tool" && step.name === "Edit" && /diff\.tsx/.test(String(step.input.file_path))); return Math.max(n, 0) })
  const [play, setPlay] = useState(false)
  useEffect(() => { if (!play) return; const t = setInterval(() => setAt((n) => (n + 1 < all.length ? n + 1 : (setPlay(false), n))), 700); return () => clearInterval(t) }, [play, all.length])
  const { step, chapter } = all[at]
  const line = describe(step)
  const path = step.t === "tool" ? String(step.input.file_path ?? "") : ""
  const [lead] = d.reply.split(/\n\n/)
  const rows = useMemo(() => inFile(all[at].step, d.work.slice(0, d.work.indexOf(all[at].step))), [d, at]) // eslint-disable-line
  return (
    <div className="flex h-full gap-3 p-3 pt-12">
      <aside className="flex w-[23rem] shrink-0 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 scrollbar-none [mask-image:linear-gradient(#000_calc(100%-3rem),transparent)]">
          <h1 className="text-[1.6rem] leading-[1.15] font-semibold tracking-[-0.025em] text-balance">{d.title}</h1>
          <p className="mt-3 line-clamp-3 text-[15px] leading-relaxed text-muted-foreground">{plain(d.ask)}</p>
          <ol className="mt-7 space-y-1">
            {d.parts.map((c, n) => (
              <li key={n}>
                <button type="button" onClick={() => setAt(all.findIndex((s) => s.chapter === n))}
                  className={cn("relative w-full rounded-xl px-3 py-2 text-left text-[14px] leading-snug transition hover:bg-muted", n === chapter ? "bg-muted text-foreground before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-full before:bg-yuzu" : "text-muted-foreground")}>
                  <span className={n === chapter ? "" : "line-clamp-1"}>{c.title}</span>
                </button>
              </li>
            ))}
          </ol>
          <Streamdown className="mt-5 px-3 text-[15px] leading-relaxed">{lead}</Streamdown>
        </div>
        <Box id={id} turn={d.turn} />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col gap-3">
        <section className="glass-thick flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.5rem]">
          <div className="flex items-end justify-between gap-6 px-6 pt-5 pb-4">
            <div className="min-w-0"><p className="truncate text-sm text-muted-foreground">{path ? path.replace(`${d.turn.cwd}/`, "").replace(/\/[^/]*$/, "") : "Ran a command"}</p><h2 className="mt-0.5 truncate text-[22px] font-semibold tracking-tight">{path ? name(path) : line.title}</h2></div>
            {path && line.kind === "edit" && <p className="shrink-0 text-sm"><Count {...(edited([step])[0] ?? { added: 0, removed: 0 })} /></p>}
          </div>
          {rows ? <FileView rows={rows} /> : <Lines step={step} className="min-h-0 flex-1 pb-6 text-[13.5px]" />}
        </section>
        <footer className="glass-card flex items-center gap-4 rounded-[1.25rem] px-4 py-3">
          <button type="button" aria-label={play ? "Pause" : "Replay"} onClick={() => setPlay(!play)} className="grid size-9 shrink-0 place-items-center rounded-full bg-yuzu text-black transition active:scale-95">{play ? <PauseIcon className="size-4 fill-current" /> : <PlayIcon className="size-4 translate-x-px fill-current" />}</button>
          <div className="flex h-9 min-w-0 flex-1 items-end">
            {all.map(({ step: s, chapter: c }, n) => {
              const { kind } = describe(s)
              return (
                <button key={n} type="button" aria-label={describe(s).title} onClick={() => setAt(n)} className={cn("group flex h-full flex-1 items-end justify-center", n && all[n - 1].chapter !== c && "ml-2.5")}>
                  <i className={cn("w-1 rounded-full transition-all group-hover:h-9", n === at ? "h-9 w-1.5" : kind === "edit" ? "h-6" : kind === "run" ? "h-4" : "h-2", s.t === "tool" && s.error ? "bg-destructive" : TONE[kind], n > at && "opacity-40")} />
                </button>
              )
            })}
          </div>
          <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{at + 1} of {all.length}</span>
        </footer>
      </main>
    </div>
  )
}

export const look = () => localStorage.getItem("look")

export function ThreadLook({ id }: { id: string }) {
  const d = useTurn(id, 0)
  if (!d) return null
  return look() === "stage" ? <Stage d={d} id={id} /> : <Story d={d} id={id} />
}
