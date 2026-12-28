import { useMutation, useQueryClient } from "@tanstack/react-query"

import { Failed } from "@/app/agents/details"
import { every } from "@/app/agents/words"
import { usePlans } from "@/app/data"
import { useConnectors } from "@/app/knowledge/data"
import { ToolLogo } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { gyoza, type Agent } from "@/lib/gyoza"

function Row({ title, about, children }: { title: string; about: string; children: React.ReactNode }) {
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
  const connectors = all.data?.filter((c) => c.claude === "on" && c.claude_name) ?? []
  const allowed = a.connectors ?? []
  const change = useMutation({
    mutationFn: (apply: () => Promise<unknown>) => apply(),
    onSettled: () => queries.invalidateQueries({ queryKey: ["agents"] }),
  })
  const tool = a.plan === "codex" ? "codex" : "claude"
  // An agent stays on its plan; only the model within it can change.
  const models = [
    ...(tool === "codex" ? [{ value: "", label: "Codex's own" }] : []),
    ...(plans.data?.find((p) => p.tool === tool)?.models.filter((m) => !m.older).map((m) => ({ value: m.id, label: m.name })) ?? []),
  ]
  if (!models.some((m) => m.value === a.model)) models.push({ value: a.model, label: a.model || "Default" })
  const runs = a.runs ?? 2
  const counts = [...new Set([1, 2, 3, 4, 5, runs])].sort((x, y) => x - y)

  return (
    <Section title="Settings">
      <Rows>
        <Row title="How often" about="Chosen when the agent was made.">
          <span className="text-muted-foreground">{every(a.every)}</span>
        </Row>
        <Row title="Model" about="Used from its next turn.">
          <Select items={models} value={a.model} onValueChange={(v) => change.mutate(() => gyoza.agentModel(a.name, v ?? ""))}>
            <SelectTrigger size="sm" className="min-w-36" aria-label="Model" disabled={change.isPending}><ToolLogo tool={tool} /><SelectValue /></SelectTrigger>
            <SelectContent>{models.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
          </Select>
        </Row>
        {tool === "claude" && (
          <Row title="Connectors" about="It can do anything a picked one allows, without asking you first.">
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={change.isPending} />}>{allowed.length ? `${allowed.length} picked` : "None"}</DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {!connectors.length && <p className="px-2 py-1.5 text-sm text-muted-foreground">{all.isFetching ? "Asking Claude Code…" : "No connectors are on. Add one in Settings."}</p>}
                {connectors.map((c) => (
                  <DropdownMenuCheckboxItem key={c.name} checked={allowed.includes(c.claude_name!)}
                    onCheckedChange={(on) => change.mutate(() => gyoza.agentConnectors(a.name, on ? [...allowed, c.claude_name!] : allowed.filter((n) => n !== c.claude_name)))}>
                    {c.name}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </Row>
        )}
        {a.project && (
          <>
            <Row title="Runs at once" about="How many tickets it works on at the same time.">
              <Select value={runs} onValueChange={(v) => v && change.mutate(() => gyoza.agentRuns(a.name, v))}>
                <SelectTrigger size="sm" className="min-w-16" aria-label="Runs at once" disabled={change.isPending}><SelectValue /></SelectTrigger>
                <SelectContent>{counts.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
            <Row title="Push" about="Send finished work to your remote repository after merging it.">
              <Switch aria-label="Push after merging" checked={!!a.push} disabled={change.isPending}
                onCheckedChange={(on) => change.mutate(() => gyoza.agentPush(a.name, on))} />
            </Row>
          </>
        )}
      </Rows>
      <Failed what="That setting was not saved." error={change.error} />
    </Section>
  )
}
