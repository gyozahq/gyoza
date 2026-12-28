import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query"
import { ChevronRightIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { projectPath, threadPath } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { past } from "@/app/settings/past"
import { Failed, Loading, Pick, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { gyoza, type Tool, type Usage } from "@/lib/gyoza"
import { useNow } from "@/lib/now"
import { cn } from "@/lib/utils"

const NAMES: Record<Tool, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok Build" }
const INK: Record<Tool, string> = { claude: "bg-foreground", codex: "bg-muted-foreground/60", grok: "bg-muted-foreground/30" }
const TOOLS = Object.keys(NAMES) as Tool[]
const DAYS = [[1, "24 hours"], [7, "7 days"], [30, "30 days"], [90, "90 days"]] as const

const count = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n)
const money = (n: number) => `$${n.toLocaleString("en", { minimumFractionDigits: n >= 100 ? 0 : 2, maximumFractionDigits: n >= 100 ? 0 : 2 })}`
const when = (t: number) => new Date(t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const last = (path: string) => path.split("/").pop() || path

/** Figures in columns: the first column names the row, the rest are numbers. */
function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-2xl glass-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-muted-foreground">
            {head.map((h, i) => <th key={i} className={cn("px-3 py-2 font-normal whitespace-nowrap", i ? "text-right" : "text-left")}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row, n) => (
            <tr key={n}>{row.map((cell, i) => <td key={i} className={cn("px-3 py-2", i ? "text-right whitespace-nowrap tabular-nums" : "w-full max-w-0 truncate max-md:w-auto max-md:max-w-40")}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function More({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Collapsible className="flex flex-col gap-4">
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group self-start text-muted-foreground" />}>
        <ChevronRightIcon className="transition-transform group-data-panel-open:rotate-90" /> {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-8">{children}</CollapsibleContent>
    </Collapsible>
  )
}

/** One bar for each day, or each hour for the last 24, split by tool. */
function buckets(hours: Usage["hours"], days: number) {
  const start = new Date()
  if (days === 1) start.setHours(start.getHours() - 23, 0, 0, 0)
  else {
    start.setDate(start.getDate() - days + 1)
    start.setHours(0, 0, 0, 0)
  }
  const rows = Array.from({ length: days === 1 ? 24 : days }, (_, i) => {
    const at = new Date(start)
    if (days === 1) at.setHours(at.getHours() + i)
    else at.setDate(at.getDate() + i)
    const label = at.toLocaleString([], days === 1 ? { hour: "numeric" } : { month: "short", day: "numeric" })
    return { at, label, tokens: { claude: 0, codex: 0, grok: 0 }, cost: { claude: 0, codex: 0, grok: 0 } }
  })
  for (const [time, tool, tokens, cost] of hours) {
    const row = rows.findLast((r) => r.at.getTime() <= time * 1000)
    if (row) {
      row.tokens[tool] += tokens
      row.cost[tool] += cost
    }
  }
  return rows
}

const both = (v: Record<Tool, number>) => v.claude + v.codex + v.grok

function Chart({ hours, days }: { hours: Usage["hours"]; days: number }) {
  const [view, setView] = useState<"tokens" | "cost">("tokens")
  const tools = TOOLS.filter((t) => t !== "grok" || hours.some((h) => h[1] === t))
  const rows = buckets(hours, days)
  const show = view === "cost" ? money : count
  const max = Math.max(1e-9, ...rows.map((r) => both(r[view])))
  const per = days === 1 ? "hour" : "day"

  return (
    <Section title={`By ${per}`} action={
      <Tabs value={view} onValueChange={setView}>
        <TabsList className="h-8! flex-row!"><TabsTrigger value="tokens">Tokens</TabsTrigger><TabsTrigger value="cost">Cost</TabsTrigger></TabsList>
      </Tabs>
    }>
      <div className="flex flex-col gap-2 rounded-xl border bg-card p-3">
        <div className="text-xs text-muted-foreground tabular-nums">{show(max)}</div>
        <div className="flex h-36 items-stretch gap-0.5 border-y">
          {rows.map((r) => (
            <Tooltip key={r.at.getTime()}>
              <TooltipTrigger render={<div tabIndex={0} aria-label={`${r.label}: ${show(both(r[view]))}`} />} className="flex min-w-0 flex-1 flex-col-reverse items-center gap-px outline-none hover:bg-muted focus-visible:bg-muted">
                {tools.map((t) => r[view][t] > 0 && <div key={t} className={cn("min-h-px w-full max-w-6 last:rounded-t-sm", INK[t])} style={{ height: `${(100 * r[view][t]) / max}%` }} />)}
              </TooltipTrigger>
              <TooltipContent>{r.label}: {tools.map((t) => `${NAMES[t]} ${show(r[view][t])}`).join(", ")}</TooltipContent>
            </Tooltip>
          ))}
        </div>
        <div className="flex justify-between text-xs text-muted-foreground"><span>{rows[0].label}</span><span>{rows[rows.length - 1].label}</span></div>
        <div className="flex gap-4 text-xs text-muted-foreground">
          {tools.map((t) => <span key={t} className="flex items-center gap-1.5"><span className={cn("size-2 rounded-xs", INK[t])} />{NAMES[t]}</span>)}
        </div>
      </div>
      <More title={`Each ${per} as a table`}>
        <Table head={[days === 1 ? "Hour" : "Day", "Tokens", "Cost"]} rows={rows.filter((r) => both(r.tokens)).reverse().map((r) => [r.label, count(both(r.tokens)), money(both(r.cost))])} />
      </More>
    </Section>
  )
}

/** The engine reports one project at a time, so each is asked for on its own. */
function ByProject({ projects, days, tool }: { projects: string[]; days: number; tool: string }) {
  const reports = useQueries({ queries: projects.map((p) => ({ queryKey: ["usage", days, p, tool], queryFn: () => gyoza.usage(days, p, tool), staleTime: 60_000 })) })
  const rows = projects
    .flatMap((path, i) => {
      const u = reports[i].data
      return u?.all.calls ? [{ path, sessions: u.sessions, sum: u.all }] : []
    })
    .sort((a, b) => b.sum.total - a.sum.total)
  const waiting = reports.some((r) => r.isPending)
  if (!waiting && !rows.length) return null
  return (
    <Section title="By project" action={waiting && <Spinner />}>
      <Table head={["Project", "Sessions", "Tokens", "Cost"]} rows={rows.map((r) => [
        <Link key={r.path} to={projectPath(r.path)} className="hover:underline" title={r.path}>{last(r.path)}</Link>, r.sessions, count(r.sum.total), money(r.sum.cost),
      ])} />
      {reports.some((r) => r.isError) && <Failed text="Some projects could not be counted." />}
    </Section>
  )
}

function Limits({ limits }: { limits: Usage["limits"] }) {
  const now = useNow() / 1000
  return (
    <Section title="Plan limits">
      {limits.length === 0 ? <p className="text-sm text-muted-foreground">No limit information in these chats yet.</p> : (
        <Rows>
          {limits.map((l, i) => {
            const over = !!l.resets && l.resets < now
            return (
              <Row key={i} title={<><ToolLogo tool={l.tool} /> {NAMES[l.tool]}, {l.minutes === 300 ? "5 hours" : l.minutes === 10080 ? "1 week" : "plan window"}</>}
                about={[l.resets && `${over ? "Reset" : "Resets"} ${when(l.resets)}`, `seen ${past(l.seen)}`].filter(Boolean).join(" · ")}>
                <span className={cn("text-sm tabular-nums", !over && (l.used ?? 100) >= 90 && "text-wait")}>
                  {over ? "Has reset since" : l.used == null ? "Limit reached" : `${Math.round(l.used)}% used`}
                </span>
              </Row>
            )
          })}
        </Rows>
      )}
      <p className="text-sm text-muted-foreground">Codex records how much of each window is used. Claude Code only records when a window is full.</p>
    </Section>
  )
}

/** Weekly numbers from learning: how many chats had a problem worth learning from. */
function Weeks() {
  const activity = useQuery({ queryKey: ["activity"], queryFn: gyoza.activity, refetchInterval: (q) => (q.state.data?.weeks.length ? false : 60_000) })
  const weeks = activity.data?.weeks ?? []
  return (
    <Section title="Chats each week, and the ones with a problem">
      {activity.isPending && <Loading rows={2} />}
      {activity.isError && <Failed text="Could not load the weekly numbers." retry={() => activity.refetch()} />}
      {activity.data && !weeks.length && <p className="text-sm text-muted-foreground">No weekly numbers yet. They come from LangSmith once learning is set up.</p>}
      {!!weeks.length && (
        <Table head={["Week", "Chats", "With a problem", "Chat tokens", "Learning tokens"]} rows={weeks.map((w) => [
          w.week.replace(/^\d+-W/, "Week "), w.conversations,
          `${w.with_signals}${w.conversations ? ` (${Math.round((100 * w.with_signals) / w.conversations)}%)` : ""}`,
          count(w.chat_tokens), count(w.factory_tokens),
        ])} />
      )}
    </Section>
  )
}

function Details({ usage }: { usage: Usage }) {
  const tickets = useQuery({ queryKey: ["tickets", ""], queryFn: () => gyoza.tickets("") })
  const titles = Object.fromEntries((tickets.data ?? []).map((t) => [t.id, t.title]))
  const a = usage.all
  const used = Object.entries(usage.tickets).sort((x, y) => y[1].total - x[1].total).slice(0, 12)
  const runs = ([["new", "New thread"], ["resumed", "Resumed thread"], ["limit", "Stopped by a plan limit"], ["failed", "Failed for another reason"]] as const)
    .flatMap(([key, name]) => {
      const run = usage.runs[key]
      return run ? [[name, run[0], count(run[1] / run[0])]] : []
    })

  return (
    <More title="More detail">
      <Section title="Tokens by type">
        <Table head={["Type", "Amount"]} rows={[
          ["Read from cache", count(a.read)], ["New input", count(a.input)], ["Written to cache", count(a.write)],
          ["Thinking", count(a.thinking)], ["Other output", count(a.output - a.thinking)], ["Saved by the cache", money(a.saved)],
        ]} />
      </Section>
      <Section title="Where tokens were lost">
        <Table head={["What happened", "Calls", "Tokens", "Cost"]} rows={([["Requests cut off by a plan limit", usage.waste.limit], ["Sorting out merge clashes", usage.waste.clash]] as const)
          .map(([name, s]) => [name, s.calls, count(s.total), money(s.cost)])} />
      </Section>
      {!!used.length && (
        <Section title="Tickets">
          <Table head={["Ticket", "Cached", "New input", "Output", "Cost"]} rows={used.map(([id, s]) => [
            `${id} ${titles[id] ?? ""}`, count(s.read), count(s.input + s.write), count(s.output), money(s.cost),
          ])} />
        </Section>
      )}
      {!!runs.length && <Section title="Ticket runs"><Table head={["How the run went", "Runs", "Tokens per run"]} rows={runs} /></Section>}
      {usage.starts.map((s) => (
        <Section key={s.tool} title={`What a new ${NAMES[s.tool]} session loads before its first reply: ${count(s.tokens)} tokens`}>
          {s.parts.length > 1
            ? <Table head={["Loaded", "Tokens (estimate)"]} rows={s.parts.map(([name, n]) => [name, count(n)])} />
            : <p className="text-sm text-muted-foreground">Average of {s.sessions} sessions. {NAMES[s.tool]} does not record the parts.</p>}
        </Section>
      ))}
    </More>
  )
}

export function UsageSection() {
  const [days, setDays] = useState<number>(7)
  const [project, setProject] = useState("")
  const [tool, setTool] = useState("")
  const report = useQuery({ queryKey: ["usage", days, project, tool], queryFn: () => gyoza.usage(days, project, tool), placeholderData: keepPreviousData, retry: false })
  const u = report.data
  const projects = [...new Set([...(u?.projects ?? []), project])].filter(Boolean)

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={days} onValueChange={setDays}>
          <TabsList className="h-8! flex-row!">{DAYS.map(([n, name]) => <TabsTrigger key={n} value={n}>{name}</TabsTrigger>)}</TabsList>
        </Tabs>
        <span className="flex-1" />
        <Pick label="Project" value={project} onChange={setProject} options={[{ value: "", label: "All projects" }, ...projects.map((p) => ({ value: p, label: last(p) }))]} />
        <Pick label="Tool" value={tool} onChange={setTool} options={[{ value: "", label: "All tools" }, ...TOOLS.filter((t) => t !== "grok" || tool === t || u?.agents.some((g) => g.tool === t)).map((t) => ({ value: t, label: NAMES[t] }))]} />
        <Button variant="ghost" size="sm" disabled={report.isFetching} onClick={() => report.refetch()}>{report.isFetching && <Spinner />} Refresh</Button>
      </div>
      {report.isPending && <Loading rows={4} />}
      {report.isError && <Failed text="Could not count usage." retry={() => report.refetch()} />}
      {u && !u.all.calls && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No tokens used here</EmptyTitle>
            <EmptyDescription>Pick a longer time or another project, or start a thread.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {u && !!u.all.calls && (
        <>
          <div className="grid grid-cols-3 divide-x rounded-xl border bg-card">
            {([[money(u.all.cost), "at API list prices"], [count(u.all.total), "tokens"], [u.sessions, "sessions"]] as const).map(([value, label]) => (
              <div key={label} className="flex flex-col px-3 py-2.5">
                <span className="text-2xl font-semibold tracking-tight">{value}</span>
                <span className="text-sm text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>
          {!!u.unpriced.length && <p className="text-sm text-muted-foreground">No list price for {u.unpriced.join(", ")}, so its cost is left out.</p>}
          <Chart hours={u.hours} days={days} />
          <Section title="By tool">
            <Table head={["Tool", "Sessions", "Tokens", "Share", "Cost"]} rows={u.agents.map((g) => [
              NAMES[g.tool], g.sessions, count(g.sum.total), `${Math.round((100 * g.sum.total) / u.all.total)}%`, money(g.sum.cost),
            ])} />
          </Section>
          {!!Object.keys(u.byAgent).length && (
            <Section title="By agent">
              <Table head={["Agent", "Turns and workers", "Tokens", "Cost"]} rows={Object.entries(u.byAgent).sort((x, y) => y[1].total - x[1].total)
                .map(([name, s]) => [name, s.calls, count(s.total), money(s.cost)])} />
            </Section>
          )}
          {!project && <ByProject projects={u.projects} days={days} tool={tool} />}
          <Section title="Largest threads">
            <Table head={["Thread", "Tokens", "Cost"]} rows={u.top.map((t) => [
              <Link key={t.id} to={threadPath(t)} className="flex items-center gap-2 hover:underline">
                <ToolLogo tool={t.id.split(":")[0] as Tool} />
                <span className="truncate">{t.title.replace(/<[^>]*>/g, " ").trim() || "Pasted text"}</span>
              </Link>,
              count(t.sum.total), money(t.sum.cost),
            ])} />
          </Section>
          <Limits limits={u.limits.filter((l) => !tool || l.tool === tool)} />
          <Details usage={u} />
        </>
      )}
      <Weeks />
    </>
  )
}
