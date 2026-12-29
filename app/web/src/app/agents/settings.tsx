import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Failed } from "@/app/agents/details"
import { agentTool, every } from "@/app/agents/words"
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
import { runsWhen } from "@/lib/agents"
import { gyoza, paired, type Agent, type TriggerAction, type TriggerKind } from "@/lib/gyoza"
import { outcomeWords, RISK_WORDS, type RiskTier } from "@/lib/risk"

const AGENT_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok Build" }
const TIER_ORDER = ["high", "medium", "low", "unknown"]
const INTERVALS = [15, 30, 60, 180, 360, 1440, 10080]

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
  const tool = agentTool(a)
  const connectors = all.data?.flatMap((c) => {
    const name = tool === "codex" ? c.codex_name : c.claude_name
    return (tool === "codex" ? c.codex : c.claude) === "on" && name ? [{ key: name, name: c.name }] : []
  }) ?? []
  const allowed = a.connectors ?? []
  const change = useMutation({
    mutationFn: (apply: () => Promise<unknown>) => apply(),
    onSettled: () => queries.invalidateQueries({ queryKey: ["agents"] }),
  })
  const [draft, setDraft] = useState<number | null>(null)
  const saveEvery = useMutation({
    mutationFn: (minutes: number) => gyoza.agentEvery(a.name, minutes),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["agents"] })
      setDraft(null)
    },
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
  const wip = a.wip ?? 0
  const caps = [...new Set([0, 2, 3, 4, 6, 8, wip])].sort((x, y) => x - y).map((n) => ({ value: n, label: n ? String(n) : "No cap" }))
  const ledger = Object.entries(a.ledger ?? {})
  const triggers = a.triggers ?? {}
  const active = Object.values(triggers).some((t) => t?.on)
  const onTriggers = !!a.gallery && active
  const canEditEvery = !onTriggers && !paired
  const shownEvery = draft ?? a.every
  const everyChoices = [...new Set([...INTERVALS, shownEvery])].sort((x, y) => x - y).map((value) => ({ value, label: every(value) }))
  const everyChanged = draft !== null && draft !== a.every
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
        <Row title="How often" about={onTriggers ? "Controlled by the triggers below."
          : canEditEvery ? "The next turn is one interval after you save." : "Chosen when the agent was made."}>
          {canEditEvery ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Select items={everyChoices} value={shownEvery} disabled={saveEvery.isPending}
                onValueChange={(v) => { if (v != null) setDraft(Number(v)) }}>
                <SelectTrigger size="sm" className="min-w-28" aria-label="How often"><SelectValue /></SelectTrigger>
                <SelectContent>{everyChoices.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
              {everyChanged && <>
                <Button type="button" variant="outline" size="sm" disabled={saveEvery.isPending} onClick={() => setDraft(null)}>Cancel</Button>
                <Button type="button" size="sm" disabled={saveEvery.isPending} onClick={() => saveEvery.mutate(draft!)}>
                  {saveEvery.isPending ? "Saving…" : "Save"}
                </Button>
              </>}
            </div>
          ) : (
            <span className="text-muted-foreground">{runsWhen(a)}</span>
          )}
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
        {tool !== "grok" && <Row title="Connectors" about="It can do anything a picked one allows, without asking you first.">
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
        </Row>}
        {a.project && !a.gallery && (
          <>
            <Row title="Runs at once" about="How many tickets it works on at the same time.">
              <Select value={runs} onValueChange={(v) => v && change.mutate(() => gyoza.agentRuns(a.name, v))}>
                <SelectTrigger size="sm" className="min-w-16" aria-label="Runs at once" disabled={locked}><SelectValue /></SelectTrigger>
                <SelectContent>{counts.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
            <Row title="Work in progress" about="Most tickets started and not yet merged. New ones wait until one merges.">
              <Select items={caps} value={wip} onValueChange={(v) => v !== null && change.mutate(() => gyoza.agentWip(a.name, v))}>
                <SelectTrigger size="sm" className="min-w-24" aria-label="Work in progress cap" disabled={locked}><SelectValue /></SelectTrigger>
                <SelectContent>{caps.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
            <Row title="Light review for low risk" about="A small change with tests, or docs only, is reviewed by its diff and tests, without the real flow.">
              <Switch aria-label="Light review for low risk" checked={!!a.light} disabled={locked}
                onCheckedChange={(on) => change.mutate(() => gyoza.agentLight(a.name, on))} />
            </Row>
            <Row title="Push" about="Send finished work to your remote repository after merging it.">
              <Switch aria-label="Push after merging" checked={!!a.push} disabled={locked}
                onCheckedChange={(on) => change.mutate(() => gyoza.agentPush(a.name, on))} />
            </Row>
          </>
        )}
      </Rows>
      <Failed what="The new schedule was not saved." error={saveEvery.error} />
    </Section>
    {a.project && (
      <Section title="Review outcomes">
        {!ledger.length ? <p className="text-sm text-muted-foreground">Merged, sent back and reverted tickets show here by agent and risk.</p> : (
          <Rows>
            {ledger.map(([agent, tiers]) => (
              <Row key={agent} title={AGENT_NAMES[agent] ?? agent} about={
                TIER_ORDER.filter((t) => tiers[t]).map((t) => `${RISK_WORDS[t as RiskTier] ?? "No tier"}: ${outcomeWords(tiers[t])}`).join(" · ")
              }>{null}</Row>
            ))}
          </Rows>
        )}
      </Section>
    )}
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
