import { ShieldAlertIcon, ShieldCheckIcon } from "lucide-react"

import { Details, Raw } from "@/app/agents/details"
import type { RunReport } from "@/lib/gyoza"
import { reportCounts, reportLine } from "@/lib/run-report"
import { cn } from "@/lib/utils"

function List({ title, items, total }: { title: string; items: string[]; total: number }) {
  if (!items.length) return null
  const more = total > items.length ? `\n… and ${total - items.length} more` : ""
  return <Details label={`${title} (${total})`}><Raw text={items.join("\n") + more} /></Details>
}

/** What an unattended run did: one sentence, and each list one click away. */
export function RunReportCard({ report: r, title = "What it did", className }: { report: RunReport; title?: string; className?: string }) {
  const n = reportCounts(r)
  const Icon = n.refused ? ShieldAlertIcon : ShieldCheckIcon
  const tools = Object.entries(r.tools ?? {}).sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} × ${count}`)
  return (
    <div className={cn("flex flex-col gap-1 rounded-xl border p-3 text-sm", className)}>
      <p className="flex items-center gap-2 font-medium">
        <Icon className={cn("size-4", n.refused ? "text-destructive" : "text-muted-foreground")} /> {title}
      </p>
      <p className="text-muted-foreground">{reportLine(r)}</p>
      <List title="Commands run" items={r.commands} total={n.commands} />
      <List title="Files changed" items={r.files} total={n.files} />
      <List title="Network" items={r.network} total={n.network} />
      <List title="Tools used" items={tools} total={tools.length} />
      <List title="Refused" items={r.refused} total={n.refused} />
    </div>
  )
}
