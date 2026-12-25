import { BrainIcon, CheckIcon, FileTextIcon, GlobeIcon, MessageSquareIcon, PencilIcon, SearchIcon, TerminalIcon, UsersIcon, WrenchIcon } from "lucide-react"
import { useEffect, useState } from "react"

import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from "@/components/ui/trace"
import { Spinner } from "@/components/ui/spinner"
import type { Step } from "@/lib/gyoza"
import { describe, isHelper, took, type Kind } from "@/lib/steps"

const ICONS: Record<Kind, typeof WrenchIcon> = {
  read: FileTextIcon, edit: PencilIcon, run: TerminalIcon, search: SearchIcon, web: GlobeIcon, think: BrainIcon, note: MessageSquareIcon, other: WrenchIcon,
}

type LineProps = { step: Step; running?: boolean; open?: boolean }

const StepLine = (p: LineProps) =>
  p.step.t === "tool" && isHelper(p.step) ? <Helper step={p.step} running={p.running} open={p.open} /> : <PlainStep {...p} />

function PlainStep({ step, running, open }: LineProps) {
  const { kind, title, detail } = describe(step)
  const Icon = ICONS[kind]
  const [shown, setShown] = useState(!!open)
  useEffect(() => { if (open) setShown(true) }, [open])
  const line = (
    <TraceLine status={running ? "running" : step.t === "tool" && step.error ? "error" : undefined}>
      <TraceIcon><Icon /></TraceIcon>
      <TraceTitle>{title}</TraceTitle>
    </TraceLine>
  )
  const body = step.t === "tool" && step.out && !detail ? step.out : detail
  if (!body || body === title) return line
  return (
    <TraceCollapsible open={shown} onOpenChange={setShown}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {kind === "run" || kind === "edit" ? (
          <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap scrollbar-thin">
            {body.split("\n").map((l, n) => (
              <div key={n} className={kind === "edit" ? (l.startsWith("+") ? "text-good" : "text-destructive") : undefined}>{l || " "}</div>
            ))}
          </pre>
        ) : (
          <p className="text-sm whitespace-pre-wrap">{body}</p>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

/** One helper: its task, the steps it took, its result, and whether it is still running. */
function Helper({ step, running, open }: { step: Extract<Step, { t: "tool" }>; running?: boolean; open?: boolean }) {
  const { title, detail } = describe(step)
  const live = !!running && step.out == null
  const kids = step.steps ?? []
  const said = [...kids].reverse().find((s) => s.t === "text")
  const [shown, setShown] = useState(live || !!open)
  useEffect(() => { if (open) setShown(true) }, [open])
  return (
    <TraceCollapsible open={shown} onOpenChange={setShown}>
      <TraceCollapsibleTrigger>
        <TraceLine status={live ? "running" : step.error ? "error" : undefined}>
          <TraceIcon>{live ? <Spinner /> : <UsersIcon />}</TraceIcon>
          <TraceTitle>{title}</TraceTitle>
          <TraceDescription>{live ? "running" : step.error ? "failed" : "done"}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <div className="flex flex-col gap-2">
          {detail && detail !== title && <p className="text-sm whitespace-pre-wrap">{detail}</p>}
          {kids.length > 0 && <Trace>{kids.map((s, n) => <StepLine key={n} step={s} running={live && n === kids.length - 1} />)}</Trace>}
          {step.out && step.out !== (said?.t === "text" ? said.text : "") && (
            <p className="text-sm whitespace-pre-wrap">{step.out}</p>
          )}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function toolCount(steps: Step[]): number {
  return steps.reduce((n, s) => n + (s.t === "tool" ? 1 + toolCount(s.steps ?? []) : 0), 0)
}

/** An agent's work: what it is doing now while it runs, folded into one line once it is done. */
export function Work({ steps, running, ms, reveal, revealStep }: { steps: Step[]; running?: boolean; ms?: number; reveal?: boolean; revealStep?: number }) {
  const [open, setOpen] = useState(!!running)
  useEffect(() => { if (running || reveal) setOpen(true) }, [running, reveal])
  if (!steps.length && !running) return null
  const tools = steps.filter((s) => s.t === "tool")
  const now = steps.findLast((s) => s.t === "tool")
  const edited = new Set(tools.map(describe).filter((l) => l.kind === "edit").map((l) => l.title)).size
  const n = toolCount(steps)
  return (
    <Trace>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? "running" : undefined}>
            <TraceIcon>{running ? <Spinner /> : <CheckIcon className="text-good" />}</TraceIcon>
            <TraceTitle>{running ? (now ? describe(now).title : "Thinking") : ms ? `Worked for ${took(ms)}` : "Worked"}</TraceTitle>
            {n > 0 && (
              <TraceDescription>
                {n} {n === 1 ? "step" : "steps"}{edited > 0 && `, ${edited} ${edited === 1 ? "file" : "files"} edited`}
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>{steps.map((s, i) => <StepLine key={i} step={s} running={running && i === steps.length - 1} open={reveal && i === revealStep} />)}</Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
