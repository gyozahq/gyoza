import { useQuery } from "@tanstack/react-query"
import { CheckIcon, ClockIcon, FileTextIcon, XIcon } from "lucide-react"
import { useState } from "react"
import { Streamdown } from "streamdown"

import { Details, Failed, Raw } from "@/app/agents/details"
import { reason, toolName, when } from "@/app/agents/words"
import { RunReportCard } from "@/app/run-report"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Message, MessageContent, MessageHeader } from "@/components/ui/message"
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"
import { gyoza, type Agent, type AgentEntry } from "@/lib/gyoza"
import { took } from "@/lib/steps"

type Of<K> = Extract<AgentEntry, { kind: K }>
type TurnBlock = { lead?: Of<"lead">; tasks: Of<"worker">[]; report?: Of<"report"> }
type Titles = Map<string, string>

/** Messages as they are, and each turn with the tasks it ran. */
function blocks(log: AgentEntry[]) {
  const out: ({ person: Of<"person"> } | TurnBlock)[] = []
  for (const r of log) {
    if (r.kind === "person") out.push({ person: r })
    else if (r.kind === "lead") out.push({ lead: r, tasks: [] })
    else if (r.kind === "report") {
      const last = out.at(-1)
      if (last && "tasks" in last) last.report = r
      else out.push({ tasks: [], report: r })
    } else {
      const last = out.at(-1)
      if (last && "tasks" in last) last.tasks.push(r)
      else out.push({ tasks: [r] })
    }
  }
  return out
}

/** Ticket ids in the engine's text, replaced with the ticket's title. */
const named = (text: string, titles: Titles) => text.replace(/\b[A-Z][A-Z0-9]*-\d+\b/g, (id) => (titles.has(id) ? `“${titles.get(id)}”` : id))

/** A task's log title as a sentence. */
function sentence(w: Of<"worker">, titles: Titles) {
  const failed = w.status === "failed"
  const ticket = (id: string, known = "") => {
    const title = titles.get(id) || known
    return title ? `“${title}”` : "a ticket"
  }
  let m
  if ((m = w.title.match(/^Filed \S+?: (.*)/))) return `Filed a new ticket, “${m[1]}”`
  if ((m = w.title.match(/^Extended (\S+?): (.*)/))) return `Added detail to ${ticket(m[1], m[2])}`
  if ((m = w.title.match(/^Review (\S+?)(?:: (.*))?$/))) {
    const t = ticket(m[1], m[2])
    if (w.status === "done") return `Reviewed and merged ${t}`
    if (w.status === "sent back") return `Reviewed ${t} and sent it back`
    return failed ? `Could not finish reviewing ${t}` : `Waiting to review ${t}`
  }
  if ((m = w.title.match(/^Started (\S+) on (\w+)/))) {
    const t = ticket(m[1])
    if (w.status === "running") return `Started ${t} on ${m[2]}; still running`
    if (failed) return `Started ${t} on ${m[2]}, but the run did not finish`
    return `Ran ${t} on ${m[2]}`
  }
  if ((m = w.title.match(/^Run (\S+)$/))) return failed ? `Could not start ${ticket(m[1])}` : `Waiting to start ${ticket(m[1])}`
  if ((m = w.title.match(/^(?:Extend|File) (\S*)$/))) return `Could not update ${m[1] ? ticket(m[1]) : "the tickets"}`
  if ((m = w.title.match(/^Asked (\S+?): (.*)/))) return failed ? `Tried to ask ${m[1]}, but there is no agent by that name` : `Asked ${m[1]}: ${m[2]}`
  if (w.status === "blocked") return `${named(w.title, titles)} (blocked)`
  if (w.status === "running") return `${named(w.title, titles)} (running)`
  return failed ? `${named(w.title, titles)} (did not finish)` : named(w.title, titles)
}

/** A button for each file the agent mentions, opening it from the agent's folder. */
function Files({ folder, text }: { folder: string; text: string }) {
  const [error, setError] = useState<unknown>()
  const found = new Map([...text.matchAll(/`([\w./-]+\.[a-z0-9]{1,8})(?::(\d+))?`/gi)].map((m) => [m[1], m[2]]))
  if (!found.size) return null
  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex flex-wrap gap-1.5">
        {[...found].slice(0, 12).map(([path, line]) => (
          <Button key={path} variant="outline" size="sm" onClick={() => { setError(undefined); gyoza.openFile(folder, path, line).catch(setError) }}>
            <FileTextIcon /> {path}
          </Button>
        ))}
      </div>
      <Failed what="That file could not be opened." error={error} />
    </div>
  )
}

function Task({ task: w, agent, titles }: { task: Of<"worker">; agent: Agent; titles: Titles }) {
  const bad = w.status === "failed" || w.status === "blocked"
  const Icon = w.status === "done" ? CheckIcon : bad ? XIcon : ClockIcon
  const color = w.status === "done" ? "text-good" : bad ? "text-destructive" : w.status === "running" ? "text-live" : "text-wait"
  const line = w.status === "running" ? "running" : bad ? "error" : undefined
  return (
    <TraceCollapsible defaultOpen={bad}>
      <TraceCollapsibleTrigger>
        <TraceLine status={line}>
          <TraceIcon><Icon className={color} /></TraceIcon>
          <TraceTitle>{sentence(w, titles)}</TraceTitle>
          <TraceDescription className={bad ? "text-destructive" : w.status === "running" ? "text-live" : w.status === "done" ? "text-good" : undefined}>
            {w.status}{w.seconds > 0 ? ` · ${took(w.seconds * 1000)}` : ""}
          </TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <div className="flex flex-col gap-2">
          {bad && w.result && <p className="text-sm text-destructive">{w.result}</p>}
          {!bad && w.result && <Streamdown className="text-sm">{w.result}</Streamdown>}
          <Files folder={agent.workspace} text={w.result ?? ""} />
          <Details label="Exact record"><Raw text={[w.title, w.prompt, w.result].filter(Boolean).join("\n\n")} /></Details>
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function Turn({ block: { lead, tasks, report }, agent, titles }: { block: TurnBlock; agent: Agent; titles: Titles }) {
  const note = lead?.note ?? ""
  return (
    <Message>
      <MessageContent className="gap-2">
        <MessageHeader className="px-0">{agent.name}{lead && `, ${when(lead.at)}`}</MessageHeader>
        {lead?.status === "failed" ? (
          <>
            <p className="text-destructive">This turn failed: {reason(note, toolName(agent))}.</p>
            <Details><Raw text={note} /></Details>
          </>
        ) : note && (
          <>
            <Streamdown className="text-sm leading-relaxed">{named(note, titles)}</Streamdown>
            {named(note, titles) !== note && <Details label="With ticket numbers"><Raw text={note} /></Details>}
            <Files folder={agent.workspace} text={note} />
          </>
        )}
        {tasks.length > 0 && <Trace>{tasks.map((w, n) => <Task key={n} task={w} agent={agent} titles={titles} />)}</Trace>}
        {report && <RunReportCard report={report} />}
      </MessageContent>
    </Message>
  )
}

/** A message to the agent, from the person or from another agent. Without a time it is still being sent. */
export function Said({ text, from, at }: { text: string; from?: string; at?: number }) {
  return (
    <Message align={from ? "start" : "end"}>
      <MessageContent className="gap-1">
        <MessageHeader className={from ? "px-0" : "justify-end"}>{from ?? "You"}{at ? `, ${when(at)}` : ", sending"}</MessageHeader>
        <Bubble align={from ? "start" : "end"} variant={from ? "outline" : "muted"}>
          <BubbleContent className="whitespace-pre-wrap">{text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

/** What the agent did and what it was told, oldest first. */
export function Timeline({ agent }: { agent: Agent }) {
  const tickets = useQuery({ queryKey: ["tickets", agent.project], queryFn: () => gyoza.tickets(agent.project), enabled: !!agent.project })
  const titles: Titles = new Map(tickets.data?.map((t) => [t.id, t.title]))
  return (
    <div className="flex flex-col gap-6">
      {blocks(agent.log).map((b, n) => ("person" in b
        ? <Said key={n} text={b.person.text} from={b.person.from} at={b.person.at} />
        : <Turn key={n} block={b} agent={agent} titles={titles} />))}
    </div>
  )
}
