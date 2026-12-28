import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { Failed } from "@/app/agents/details"
import { every, reason, toolName, when } from "@/app/agents/words"
import { useAgents, usePlans } from "@/app/data"
import { AgentMark, ToolLogo } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { CopyButton } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { projectAgents } from "@/lib/agents"
import { gyoza, paired, type Agent, type AgentEntry, type Tool, type Trigger, type TriggerAction, type TriggerKind } from "@/lib/gyoza"

type Starts = "" | TriggerKind
type TemplateId = "nightly" | "ci" | "weekly" | "webhook" | "custom"
type AutomationTemplate = {
  id: TemplateId; title: string; about: string; goal: string; name: string
  every: number; starts: Starts; at?: string; action: TriggerAction
}

const TEMPLATES: AutomationTemplate[] = [
  { id: "nightly", title: "Nightly check", about: "Run the tests and file a ticket for each failure.", goal: "Run the tests and file a ticket for each failure.",
    name: "nightly-check", every: 1440, starts: "daily", at: "02:00", action: "ticket" },
  { id: "ci", title: "When CI fails on main", about: "Find the cause and fix it.", goal: "When CI fails on main, find the cause and fix it.",
    name: "ci-fix", every: 1440, starts: "ci", action: "turn" },
  { id: "weekly", title: "Every Monday", about: "Update dependencies and open a pull request.", goal: "Update dependencies and open a pull request.",
    name: "weekly-deps", every: 10080, starts: "", action: "turn" },
  { id: "webhook", title: "From a webhook", about: "Turn the payload into a ticket.", goal: "Turn the webhook payload into a ticket.",
    name: "webhook-ticket", every: 1440, starts: "webhook", action: "ticket" },
  { id: "custom", title: "Custom", about: "Set the goal, start and action yourself.", goal: "",
    name: "", every: 60, starts: "", action: "turn" },
]

const TIMES = [15, 30, 60, 180, 360, 1440, 10080]
const STARTS: { value: Starts; label: string }[] = [
  { value: "", label: "On a schedule" },
  { value: "daily", label: "Every day at a time" },
  { value: "ci", label: "When CI fails" },
  { value: "webhook", label: "From a webhook" },
]
const ACTIONS: { value: TriggerAction; label: string }[] = [
  { value: "turn", label: "Start a turn" },
  { value: "ticket", label: "File a ticket" },
]

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

/** A name from the template or the first words of the goal, not taken by another agent. */
function suggest(goal: string, fallback: string, taken: string[]) {
  const from = fallback || goal.trim().split(/\s+/).slice(0, 3).join(" ")
  const base = slug(from).slice(0, 30) || "automation"
  let name = base
  for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`
  return name
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  )
}

const hookBase = /^https?:/.test(location.protocol) ? location.origin : "http://127.0.0.1:8790"
const hookUrl = (token?: string) => (token ? `${hookBase}/hook/${token}` : "")

function NewAutomationForm({ folder, onDone }: { folder: string; onDone: () => void }) {
  const plans = usePlans()
  const agents = useAgents()
  const queries = useQueryClient()
  const [picked, setPicked] = useState<TemplateId>("nightly")
  const [goal, setGoal] = useState(TEMPLATES[0].goal)
  const [typed, setTyped] = useState("")
  const [minutes, setMinutes] = useState(TEMPLATES[0].every)
  const [starts, setStarts] = useState<Starts>(TEMPLATES[0].starts)
  const [at, setAt] = useState(TEMPLATES[0].at ?? "02:00")
  const [action, setAction] = useState<TriggerAction>(TEMPLATES[0].action)
  const [modelKey, setModelKey] = useState("")
  const [created, setCreated] = useState<{ name: string; url: string }>()

  const models = (plans.data?.filter((p) => p.signed_in && p.tool !== "grok") ?? []).flatMap((p) => [
    ...(p.tool === "codex" ? [{ key: "codex:", label: "Codex's own", tool: p.tool as Tool, model: "" }] : []),
    ...p.models.filter((m) => !m.older).map((m) => ({ key: `${p.tool}:${m.id}`, label: m.name, tool: p.tool, model: m.id })),
  ])
  const model = models.find((m) => m.key === modelKey) ?? models.find((m) => m.key === "claude:sonnet") ?? models[0]
  const taken = agents.data?.map((a) => a.name) ?? []
  const name = typed || suggest(goal, TEMPLATES.find((t) => t.id === picked)?.name ?? "", taken)
  const problem = taken.includes(name) ? "Another agent has this name." : ""
  const timeOk = starts !== "daily" || /^\d{2}:\d{2}$/.test(at)
  const ready = !!model && !!agents.data && !!goal.trim() && !!name && !problem && timeOk

  const choose = (t: AutomationTemplate) => {
    setPicked(t.id)
    setGoal(t.goal)
    setTyped("")
    setMinutes(t.every)
    setStarts(t.starts)
    setAt(t.at ?? "02:00")
    setAction(t.action)
    make.reset()
  }

  const make = useMutation({
    mutationFn: async () => {
      await gyoza.newAgent({
        name, goal: goal.trim(), project: folder, every: minutes, tool: model!.tool, model: model!.model,
        on: starts ? [starts] : undefined, at: starts === "daily" ? at : undefined, action: starts ? action : undefined,
      })
      const fresh = await gyoza.agents()
      queries.setQueryData(["agents"], fresh)
      return fresh.find((a) => a.name === name)
    },
    onSuccess: async (made) => {
      if (starts === "webhook") {
        setCreated({ name, url: hookUrl(made?.triggers?.webhook?.token) })
        return
      }
      await queries.invalidateQueries({ queryKey: ["agents"] })
      onDone()
    },
  })

  if (created) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">“{created.name}” is ready. Post to this URL to start it. Keep it private.</p>
        <div className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2">
          <span className="min-w-0 flex-1 font-mono text-xs break-all">{created.url}</span>
          <CopyButton text={created.url} />
        </div>
        <DialogFooter>
          <Button type="button" onClick={onDone}>Done</Button>
        </DialogFooter>
      </div>
    )
  }

  const times = TIMES.map((t) => ({ value: t, label: every(t) }))

  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready && !make.isPending) make.mutate() }}>
      <div className="grid grid-cols-2 gap-2">
        {TEMPLATES.map((t) => (
          <button key={t.id} type="button" onClick={() => choose(t)} aria-pressed={picked === t.id}
            className={`flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left text-sm duration-100 hover:bg-accent ${picked === t.id ? "border-foreground/30 bg-accent" : ""}`}>
            <span className="font-medium">{t.title}</span>
            <span className="text-xs text-muted-foreground">{t.about}</span>
          </button>
        ))}
      </div>
      <Field label="What it does">
        <Textarea className="max-h-40 min-h-20" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What should it do each time it runs?" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Starts">
          <Select items={STARTS} value={starts} onValueChange={(v) => setStarts((v ?? "") as Starts)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{STARTS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label="Every">
          <Select items={times} value={minutes} onValueChange={(v) => v && setMinutes(v)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{times.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </div>
      {starts === "daily" && (
        <Field label="Time">
          <Input type="time" className="w-auto" value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
      )}
      {starts && (
        <Field label="When it starts">
          <Select items={ACTIONS} value={action} onValueChange={(v) => v && setAction(v as TriggerAction)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{ACTIONS.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" hint="Small letters, numbers and dashes.">
          <Input value={name} maxLength={41} onChange={(e) => setTyped(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+/, ""))} />
        </Field>
        <Field label="Model">
          <Select items={models.map((m) => ({ value: m.key, label: m.label }))} value={model?.key ?? ""} onValueChange={(v) => setModelKey(v ?? "")}>
            <SelectTrigger className="w-full">{model && <ToolLogo tool={model.tool} />}<SelectValue placeholder="Model" /></SelectTrigger>
            <SelectContent>{models.map((m) => <SelectItem key={m.key} value={m.key}><ToolLogo tool={m.tool} /> {m.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </div>
      {problem && <p className="text-wait">{problem}</p>}
      {plans.isSuccess && !models.length && <p className="text-wait">Sign in to Claude Code or Codex first.</p>}
      <Failed what="The automation could not be made." error={make.error || plans.error} />
      <DialogFooter>
        <Button type="submit" disabled={!ready || make.isPending}>{make.isPending ? "Creating…" : "Create"}</Button>
      </DialogFooter>
    </form>
  )
}

/** Creates a persistent agent in this project with a goal, trigger and action. */
function NewAutomationDialog({ folder }: { folder: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm"><PlusIcon /> New automation</Button>} />
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New automation</DialogTitle>
          <DialogDescription>It runs in this project on a timer or when something happens, on your own plan.</DialogDescription>
        </DialogHeader>
        {open && <NewAutomationForm folder={folder} onDone={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function startsText(a: Agent) {
  const parts = a.gallery && Object.values(a.triggers ?? {}).some((v) => v?.on) ? [] : [every(a.every)]
  const t = a.triggers ?? {}
  if (t.daily?.on) parts.push(`Daily ${t.daily.at ?? "09:00"}`)
  if (t.ci?.on) parts.push("CI fails")
  if (t.webhook?.on) parts.push("Webhook")
  return parts.join(" · ")
}

function actionText(a: Agent) {
  const active = Object.values(a.triggers ?? {}).filter((t): t is Trigger => !!t?.on)
  return active.some((t) => (t.action ?? "turn") === "ticket") ? "Files a ticket" : "Runs a turn"
}

function lastText(r: Extract<AgentEntry, { kind: "lead" | "worker" }>, a: Agent) {
  if (r.kind === "lead") return r.status === "failed" ? `Failed: ${reason(r.note, toolName(a))}` : r.note || "Ran a turn"
  const result = r.result.trim()
  const detail = result.length > 140 ? `${result.slice(0, 140)}…` : result
  return `${r.title}${r.status === "done" ? "" : ` (${r.status})`}${detail && detail !== r.title ? `: ${detail}` : ""}`
}

function AutomationRow({ agent: a }: { agent: Agent }) {
  const queries = useQueryClient()
  const refresh = () => queries.invalidateQueries({ queryKey: ["agents"] })
  const pause = useMutation({ mutationFn: (paused: boolean) => gyoza.agentPause(a.name, paused), onSettled: refresh })
  const run = useMutation({ mutationKey: ["agent-turn", a.name], mutationFn: () => gyoza.agentTurn(a.name), onSettled: refresh })
  const asked = useIsMutating({ mutationKey: ["agent-turn", a.name] }) > 0
  const busy = !!a.doing || asked || run.isPending
  const url = a.triggers?.webhook?.on ? hookUrl(a.triggers.webhook.token) : ""
  const last = a.log.findLast((r) => r.kind === "lead" || r.kind === "worker")
  return (
    <Item size="sm" className="items-start rounded-none">
      <ItemMedia><AgentMark name={a.name} busy={!!a.doing} off={a.paused || !!a.error} className="w-8" /></ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle><Link to={`/agent/${encodeURIComponent(a.name)}`} className="hover:underline">{a.name}</Link></ItemTitle>
        <ItemDescription className="line-clamp-none">
          <span className="line-clamp-2 block text-foreground/80">{a.goal}</span>
          <span className="block">{startsText(a)} · {actionText(a)}</span>
          <span className="block">{last ? `Last run ${when(last.at)}: ${lastText(last, a)}` : "No runs yet."}</span>
          {a.paused && <span className="block">Paused. It waits until you resume it.</span>}
          {url && (
            <span className="mt-1 flex items-center gap-2">
              <span className="min-w-0 flex-1 font-mono text-xs break-all">{url}</span>
              <span className="shrink-0"><CopyButton text={url} /></span>
            </span>
          )}
        </ItemDescription>
        <Failed what="That did not work. Try again." error={pause.error || run.error} />
      </ItemContent>
      <ItemActions className="shrink-0 max-md:basis-full max-md:justify-end">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Switch aria-label={`Pause ${a.name}`} checked={a.paused} disabled={pause.isPending} onCheckedChange={(paused) => pause.mutate(paused)} />
          Pause
        </label>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => run.mutate()}>
          {busy ? <><Spinner /> Working</> : "Run now"}
        </Button>
      </ItemActions>
    </Item>
  )
}

/** The project's persistent agents and their triggers, with pause and Run now. */
export function Automations({ folder }: { folder: string }) {
  const agents = useAgents()
  const list = projectAgents(agents.data ?? [], folder)
  return (
    <Section title="Automations" action={<div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" nativeButton={false}
        render={<Link to={`/templates?${new URLSearchParams({ project: folder })}`} />}>Browse templates</Button>
      {!paired && <NewAutomationDialog folder={folder} />}
    </div>}>
      <p className="text-sm text-muted-foreground">Persistent agents in this project that run on a timer or when something happens. {paired ? "Change their setup on your Mac." : ""}</p>
      {agents.isPending && <Skeleton className="h-24" />}
      {agents.isError && <p className="text-sm text-destructive">Gyoza could not read this project's automations.</p>}
      {agents.data && !list.length && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No automations yet</EmptyTitle>
            <EmptyDescription>{paired ? "Make one on your Mac." : "Make one to run checks, watch CI or file tickets on its own."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {!!list.length && <Rows>{list.map((a) => <AutomationRow key={a.name} agent={a} />)}</Rows>}
    </Section>
  )
}
