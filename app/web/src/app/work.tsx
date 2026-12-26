import { BrainIcon, FileTextIcon, GlobeIcon, MessageSquareIcon, PencilIcon, SearchIcon, TerminalIcon, UsersIcon, WrenchIcon } from "lucide-react"
import { useEffect, useState } from "react"

import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from "@/components/ui/trace"
import { Spinner } from "@/components/ui/spinner"
import { Badge } from "@/components/ui/badge"
import type { Step } from "@/lib/gyoza"
import { connectorOf, describe, isHelper, type Kind } from "@/lib/steps"

const ICONS: Record<Kind, typeof WrenchIcon> = {
  read: FileTextIcon, edit: PencilIcon, run: TerminalIcon, search: SearchIcon, web: GlobeIcon, think: BrainIcon, note: MessageSquareIcon, other: WrenchIcon,
}

/** `at` is the step's number in its turn, so a link can scroll to it. */
type LineProps = { step: Step; running?: boolean; open?: boolean; at?: number }

export const StepLine = (p: LineProps) =>
  p.step.t === "tool" && isHelper(p.step) ? <Helper step={p.step} running={p.running} open={p.open} at={p.at} /> : <PlainStep {...p} />

function PlainStep({ step, running, open, at }: LineProps) {
  const { kind, title, detail } = describe(step)
  const Icon = ICONS[kind]
  const connector = connectorOf(step)
  const [shown, setShown] = useState(!!open)
  useEffect(() => { if (open) setShown(true) }, [open])
  const line = (
    <TraceLine data-step={at} status={running ? "running" : step.t === "tool" && step.error ? "error" : undefined}>
      <TraceIcon><Icon /></TraceIcon>
      <TraceTitle>{title}</TraceTitle>
      {connector && <Badge variant="outline" className="font-normal text-muted-foreground">{connector}</Badge>}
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
function Helper({ step, running, open, at }: { step: Extract<Step, { t: "tool" }>; running?: boolean; open?: boolean; at?: number }) {
  const { title, detail } = describe(step)
  const live = !!running && step.out == null
  const kids = step.steps ?? []
  const said = [...kids].reverse().find((s) => s.t === "text")
  const [shown, setShown] = useState(live || !!open)
  useEffect(() => { if (open) setShown(true) }, [open])
  return (
    <TraceCollapsible open={shown} onOpenChange={setShown}>
      <TraceCollapsibleTrigger>
        <TraceLine data-step={at} status={live ? "running" : step.error ? "error" : undefined}>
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
