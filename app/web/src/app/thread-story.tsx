import { useQuery } from "@tanstack/react-query"
import { ChevronRightIcon, Maximize2Icon } from "lucide-react"
import { useEffect, useState } from "react"
import { Streamdown } from "streamdown"

import { replyLinks } from "@/app/web-link"

import { ToolLogo } from "@/app/marks"
import { Count, Marks } from "@/app/thread-parts"
import type { SentTurn } from "@/app/thread-store"
import { StepLine } from "@/app/work"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Trace } from "@/components/ui/trace"
import type { Hit } from "@/lib/find"
import { gyoza, type Tool } from "@/lib/gyoza"
import { chapters, describe, edited, leadOf, split, took, type Chapter } from "@/lib/steps"
import { cn } from "@/lib/utils"

const FOLD = 700 // letters of an older answer shown before the rest folds away

function ChapterRow({ chapter, running, step, onOpen }: { chapter: Chapter; running?: boolean; step?: number; onOpen: (step: number) => void }) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (step !== undefined) setOpen(true) }, [step])
  return (
    <li data-from={chapter.from} className="group/chapter relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-5 rounded-2xl px-4 py-2.5 pr-12 text-left transition-colors hover:bg-muted">
        <span className={cn("min-w-0 flex-1 text-[0.9375rem] leading-snug", !open && "truncate")}>{chapter.title}</span>
        {running ? <Spinner /> : <Marks steps={chapter.steps.slice(-16).map((s) => s.step)} />}
        <ChevronRightIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-90")} />
      </button>
      {chapter.steps.length > 0 && (
        <Button variant="ghost" size="icon-sm" aria-label={`Watch: ${chapter.title}`} title="See this work full size" onClick={() => onOpen(chapter.steps[0].n)}
          className="absolute top-1.5 right-1.5 text-muted-foreground opacity-0 group-hover/chapter:opacity-100 focus-visible:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100"><Maximize2Icon /></Button>
      )}
      {open && (
        <div className="px-4 pt-1 pb-4 duration-200 animate-in fade-in slide-in-from-top-1">
          {chapter.more && <p className="mb-3 max-w-prose text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground">{chapter.more}</p>}
          <Trace>{chapter.steps.map((s, i) => <StepLine key={s.n} at={s.n} step={s.step}running={running && i === chapter.steps.length - 1} open={s.n === step} />)}</Trace>
        </div>
      )}
    </li>
  )
}

/** One reply: the answer first, the files it changed, then how it got there. */
export function Story({ turn, tool, newest, running, folder, hit, onFile, onOpen, children }: {
  turn: SentTurn; tool?: Tool; newest: boolean; running?: boolean; folder: string; hit?: Hit
  onFile: (path: string) => void; onOpen: (step: number) => void; children?: React.ReactNode
}) {
  const { work, reply } = split(turn.steps)
  const parts = chapters(work)
  const files = edited(work)
  const tools = work.filter((s) => s.t === "tool")
  const { lead, rest } = leadOf(reply)
  const [all, setAll] = useState(false)
  const [how, setHow] = useState(newest)
  const inWork = hit?.where === "work" || hit?.where === "tool"
  useEffect(() => { if (inWork) setHow(true) }, [inWork])
  const changes = useQuery({ queryKey: ["changes", folder], queryFn: () => gyoza.changes(folder), enabled: !!folder && files.length > 0 })
  const known = new Set((changes.data?.files ?? []).flatMap((f) => [f.path, f.from].filter(Boolean) as string[]))
  const whole = all || newest || running || rest.length <= FOLD || hit?.where === "reply"
  const now = tools.at(-1)

  // A plain answer stays plain text. Only work gets a card.
  if (!tools.length && !running) return reply ? <div data-step={work.length} className="px-1"><Streamdown components={replyLinks} className="text-[0.9375rem] leading-relaxed">{reply}</Streamdown>{children}</div> : null

  const open = (path: string) => {
    const at = work.findLastIndex((s) => s.t === "tool" && s.input.file_path === path && describe(s).kind === "edit")
    const rel = path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path
    if (at >= 0) onOpen(at)
    else if (known.has(rel)) onFile(rel)
  }
  return (
    <div className="flex flex-col gap-3">
      <section data-step={work.length} className="glass-card rounded-3xl p-6 sm:p-7">
        <p className="mb-3 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {tool && <ToolLogo tool={tool} className="size-4" />}
          {running ? "Working" : turn.ms ? `Worked for ${took(turn.ms)}` : "Worked"}
          <span aria-hidden>·</span> {tools.length} {tools.length === 1 ? "step" : "steps"}
        </p>
        {reply ? (
          <>
            {lead && <Streamdown components={replyLinks} className="text-[1.1875rem] leading-[1.5] font-medium tracking-[-0.01em] text-pretty" isAnimating={running}>{lead}</Streamdown>}
            {rest && whole && <Streamdown components={replyLinks} className={cn("text-[0.9375rem] leading-relaxed", lead && "mt-4 text-foreground/85")} isAnimating={running}>{rest}</Streamdown>}
            {rest && !whole && <Button variant="ghost" size="sm" className="mt-2 -ml-2.5 text-muted-foreground" onClick={() => setAll(true)}>Read the full answer</Button>}
          </>
        ) : running ? (
          <button type="button" disabled={!now} onClick={() => onOpen(work.indexOf(now!))} className="flex w-full items-center gap-3 text-left text-[1.1875rem] leading-[1.5] font-medium tracking-[-0.01em]">
            <Spinner className="size-4.5 shrink-0" /> <span key={tools.length} className="min-w-0 flex-1 truncate duration-300 animate-in fade-in slide-in-from-bottom-1">{now ? describe(now).title : "Thinking"}</span>
          </button>
        ) : <p className="text-[0.9375rem] text-muted-foreground">It stopped before it wrote an answer.</p>}
        {files.length > 0 && (
          <div className="mt-5 flex flex-wrap gap-2">
            {files.map((f) => (
              <button key={f.path} type="button" title={f.path} onClick={() => open(f.path)} className="flex items-baseline gap-2.5 rounded-xl bg-muted px-3 py-1.5 text-sm transition-colors hover:bg-accent">
                <span className="max-w-52 truncate">{f.path.split("/").pop()}</span><span className="text-xs"><Count {...f} /></span>
              </button>
            ))}
          </div>
        )}
        {children}
      </section>
      {parts.length > 0 && (
        <div>
          <button type="button" aria-expanded={how} onClick={() => setHow(!how)} className="group flex w-full items-center gap-2 rounded-xl px-4 py-1.5 text-left text-sm text-muted-foreground hover:text-foreground">
            {running ? "What it is doing" : "How it got there"} <ChevronRightIcon className={cn("size-3.5 transition-transform duration-200", how && "rotate-90")} />
            {!how && <Marks steps={tools} className="ml-auto" />}
          </button>
          {how && <ol className="mt-1 duration-200 animate-in fade-in">{parts.map((c, n) => <ChapterRow key={c.from} chapter={c} onOpen={onOpen} running={running && !reply && n === parts.length - 1}
            step={inWork && hit!.step >= c.from && hit!.step < (parts[n + 1]?.from ?? work.length) ? hit!.step : undefined} />)}</ol>}
        </div>
      )}
    </div>
  )
}
