import { useMutation, useQueryClient } from "@tanstack/react-query"

import { Failed } from "@/app/agents/details"
import { every } from "@/app/agents/words"
import { AgentBudget } from "@/app/budget"
import { usePlans } from "@/app/data"
import { useConnectors } from "@/app/knowledge/data"
import { ToolLogo } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { CopyButton } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { gyoza, paired, type Agent, type TriggerAction, type TriggerKind } from "@/lib/gyoza"

function Row({ title, about, children }: { title: string; about: React.ReactNode; children: React.ReactNode }) {
  return (
    <Item size="sm" className="rounded-none">
      <ItemContent><ItemTitle>{title}</ItemTitle><ItemDescription>{about}</ItemDescription></ItemContent>
      <ItemActions>{children}</ItemActions>
    </Item>
  )
}

export function Settings({ agent: a }: { agent: Agent }) {
  const queries = useQueryClient()
  const plans = usePlans()
  const all = useConnectors()
  const tool = a.plan === "codex" ? "codex" : "claude"
  const connectors = all.data?.flatMap((c) => {
    const name = tool === "codex" ? c.codex_name : c.claude_name
    return (tool === "codex" ? c.codex : c.claude) === "on" && name ? [{ key: name, name: c.name }] : []
  }) ?? []
  const allowed = a.connectors ?? []
  const change = useMutation({
    mutationFn: (apply: () => Promise<unknown>) => apply(),
    onSettled: () => queries.invalidateQueries({ queryKey: ["agents"] }),
  })
  const locked = paired || change.isPending
  // An agent stays on its plan; only the model within it can change.
  const models = [
    ...(tool === "codex" ? [{ value: "", label: "Codex's own" }] : []),
    ...(plans.data?.find((p) => p.tool === tool)?.models.filter((m) => !m.older).map((m) => ({ value: m.id, label: m.name })) ?? []),
  ]
  if (!models.some((m) => m.value === a.model)) models.push({ value: a.model, label: a.model || "Default" })
  const runs = a.runs ?? 2
  const counts = [...new Set([1, 2, 3, 4, 5, runs])].sort((x, y) => x - y)
  const triggers = a.triggers ?? {}
  const active = Object.values(triggers).some((t) => t?.on)
  const action = Object.values(triggers).find((t) => t?.on)?.action ?? "turn"
  const actions = a.project
    ? [{ value: "turn", label: "Start a turn" }, { value: "ticket", label: "File a ticket" }]
    : [{ value: "turn", label: "Start a turn" }]
  const hookBase = /^https?:/.test(location.protocol) ? location.origin : "http://127.0.0.1:8790"
  const hookUrl = triggers.webhook?.token ? `${hookBase}/hook/${triggers.webhook.token}` : ""
  const setTrigger = (kind: TriggerKind, on: boolean, extra: { at?: string } = {}) =>
    change.mutate(() => gyoza.agentTriggers(a.name, on ? { on: [kind], ...extra } : { off: [kind] }))

  return (
    <>
    <Section title="Settings">
      {paired && <p className="text-sm text-muted-foreground">Change settings on your Mac.</p>}
      <Rows>
        <Row title="How often" about="Chosen when the agent was made.">
          <span className="text-muted-foreground">{every(a.every)}</span>
        </Row>
        <Row title="Model" about="Used from its next turn.">
          <Select items={models} value={a.model} onValueChange={(v) => change.mutate(() => gyoza.agentModel(a.name, v ?? ""))}>
            <SelectTrigger size="sm" className="min-w-36" aria-label="Model" disabled={locked}><ToolLogo tool={tool} /><SelectValue /></SelectTrigger>
            <SelectContent>{models.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
          </Select>
        </Row>
        <Row title="Budget" about="Tokens or dollars from when it is set. Reaching it pauses the agent and asks you in Needs you.">
          <AgentBudget name={a.name} budget={a.budget} disabled={locked} />
        </Row>
        <Row title="Connectors" about="It can do anything a picked one allows, without asking you first.">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={locked} />}>{allowed.length ? `${allowed.length} picked` : "None"}</DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {!connectors.length && <p className="px-2 py-1.5 text-sm text-muted-foreground">{all.isFetching ? `Asking ${tool === "codex" ? "Codex" : "Claude Code"}…` : "No connectors are on. Add one in Settings."}</p>}
              {connectors.map((c) => (
                <DropdownMenuCheckboxItem key={c.key} checked={allowed.includes(c.key)}
                  onCheckedChange={(on) => change.mutate(() => gyoza.agentConnectors(a.name, on ? [...allowed, c.key] : allowed.filter((n) => n !== c.key)))}>
                  {c.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </Row>
        {a.project && (
          <>
            <Row title="Runs at once" about="How many tickets it works on at the same time.">
              <Select value={runs} onValueChange={(v) => v && change.mutate(() => gyoza.agentRuns(a.name, v))}>
                <SelectTrigger size="sm" className="min-w-16" aria-label="Runs at once" disabled={locked}><SelectValue /></SelectTrigger>
                <SelectContent>{counts.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
            <Row title="Push" about="Send finished work to your remote repository after merging it.">
              <Switch aria-label="Push after merging" checked={!!a.push} disabled={locked}
                onCheckedChange={(on) => change.mutate(() => gyoza.agentPush(a.name, on))} />
            </Row>
          </>
        )}
      </Rows>
    </Section>
    <Section title="Triggers">
      <Rows>
        <Row title="When CI fails" about={!a.project ? "Needs a project to watch its repository."
          : triggers.ci?.on && triggers.ci.repo ? `On ${triggers.ci.repo}${triggers.ci.branch ? ` (${triggers.ci.branch})` : ""}.`
          : "On the default branch of the project's repository."}>
          <Switch aria-label="When CI fails" checked={!!triggers.ci?.on} disabled={locked || !a.project}
            onCheckedChange={(on) => setTrigger("ci", on)} />
        </Row>
        <Row title="Webhook" about="A secret URL that starts it from another app. The body is data, not instructions.">
          <Switch aria-label="Webhook" checked={!!triggers.webhook?.on} disabled={locked}
            onCheckedChange={(on) => setTrigger("webhook", on)} />
        </Row>
        {triggers.webhook?.on && hookUrl && (
          <Row title="Webhook URL" about={<span className="block break-all font-mono text-xs">{hookUrl}</span>}>
            <CopyButton text={hookUrl} />
          </Row>
        )}
        <Row title="Daily time" about="Starts a turn at this time each day.">
          {triggers.daily?.on && (
            <Input type="time" aria-label="Daily time" className="w-auto" value={triggers.daily.at ?? "09:00"} disabled={locked}
              onChange={(e) => e.target.value && setTrigger("daily", true, { at: e.target.value })} />
          )}
          <Switch aria-label="Daily time" checked={!!triggers.daily?.on} disabled={locked}
            onCheckedChange={(on) => setTrigger("daily", on)} />
        </Row>
        <Row title="When a trigger fires" about="Start a turn with the event as its message, or file a ticket in its project.">
          <Select items={actions} value={action} onValueChange={(v) => v && change.mutate(() => gyoza.agentTriggers(a.name, { action: v as TriggerAction }))}>
            <SelectTrigger size="sm" className="min-w-32" aria-label="Trigger action" disabled={locked || !active}><SelectValue /></SelectTrigger>
            <SelectContent>{actions.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent>
          </Select>
        </Row>
      </Rows>
      <Failed what="That setting was not saved." error={change.error} />
    </Section>
    </>
  )
}
