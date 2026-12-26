import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace"

/** The exact text behind a plain sentence, one click away. */
export function Details({ label = "Details", children }: { label?: string; children: React.ReactNode }) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine><TraceTitle>{label}</TraceTitle></TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>{children}</TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

export function Raw({ text }: { text: string }) {
  return <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap scrollbar-thin">{text}</pre>
}

/** An action that did not work: the sentence, with the engine's own words behind it. */
export function Failed({ what, error }: { what: string; error: unknown }) {
  if (!error) return null
  return (
    <div role="alert" className="flex flex-col gap-1 text-sm text-destructive">
      <span>{what}</span>
      <Details><Raw text={String(error).trim()} /></Details>
    </div>
  )
}
