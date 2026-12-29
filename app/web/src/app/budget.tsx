import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { gyoza, type Budget, type Spent } from "@/lib/gyoza"
import { money, tokenCount } from "@/lib/tokens"

/** A budget's two fields and what is used so far. Empty fields mean no budget, which never stops anything. */
export function BudgetFields({ kind, who, budget, spent, disabled }: { kind: "ticket" | "agent"; who: string; budget?: Budget | null; spent?: Spent; disabled?: boolean }) {
  const queries = useQueryClient()
  const [count, setCount] = useState(budget?.tokens ? String(budget.tokens) : "")
  const [usd, setUsd] = useState(budget?.usd ? String(budget.usd) : "")
  const save = useMutation({
    mutationFn: () => gyoza.setBudget(kind, who, { tokens: count.trim(), usd: usd.trim() }),
    onSettled: () => Promise.all(["tickets", "agents", "budget"].map((k) => queries.invalidateQueries({ queryKey: [k] }))),
  })
  const changed = count.trim() !== (budget?.tokens ? String(budget.tokens) : "") || usd.trim() !== (budget?.usd ? String(budget.usd) : "")
  const used = spent && `Used ${tokenCount(spent.tokens)} tokens${spent.usd ? `, ${money(spent.usd)}` : ""}${kind === "agent" && budget?.from ? " since it was set" : ""}.`
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {kind === "ticket" && <span className="text-foreground">Budget</span>}
        <Input aria-label="Token budget" inputMode="numeric" placeholder="Tokens" className="w-16 sm:w-28" value={count} disabled={disabled}
          onChange={(e) => setCount(e.target.value.replace(/[^\d]/g, ""))} />
        <span>tokens or $</span>
        <Input aria-label="Dollar budget" inputMode="decimal" placeholder="$" className="w-12 sm:w-20" value={usd} disabled={disabled}
          onChange={(e) => setUsd(e.target.value.replace(/[^\d.]/g, ""))} />
        {changed && <Button size="sm" variant="outline" disabled={disabled || save.isPending} onClick={() => save.mutate()}>{count || usd ? "Set budget" : "Clear budget"}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">
        {used} {kind === "agent" ? "" : budget?.tokens || budget?.usd ? "Reaching it stops the run and asks you in Needs you." : "No budget: runs are never stopped for what they use."}
      </p>
      {save.isError && <p className="text-xs text-destructive">{String(save.error).replace(/^Error: /, "")}</p>}
    </div>
  )
}

/** An agent's budget, with what it has used since the budget was set. */
export function AgentBudget({ name, budget, disabled }: { name: string; budget?: Budget | null; disabled?: boolean }) {
  const spent = useQuery({ queryKey: ["budget", "agent", name], queryFn: () => gyoza.budget("agent", name), retry: false })
  return <BudgetFields kind="agent" who={name} budget={budget} spent={spent.data?.spent} disabled={disabled} />
}

/** What a ticket's runs used, from the runs kept on it. */
export function ticketSpent(runs: { in?: number; out?: number; usd?: number }[] = []): Spent {
  return { tokens: runs.reduce((n, r) => n + (r.in ?? 0) + (r.out ?? 0), 0), usd: runs.reduce((n, r) => n + (r.usd ?? 0), 0) }
}
