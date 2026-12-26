import { cn } from "@/lib/utils"

type Line = { kind: "add" | "del" | "same"; text: string }

/** Line changes from the earlier text to the later one. */
export function changedLines(before: string, after: string): Line[] {
  const a = before.replace(/\n$/, "").split("\n")
  const b = after.replace(/\n$/, "").split("\n")
  if (!before && !after) return []
  if (!before) return b.map((text) => ({ kind: "add" as const, text }))
  if (!after) return a.map((text) => ({ kind: "del" as const, text }))
  const n = a.length, m = b.length
  const dp = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: Line[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ kind: "same", text: a[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ kind: "del", text: a[i++] }) }
    else out.push({ kind: "add", text: b[j++] })
  }
  while (i < n) out.push({ kind: "del", text: a[i++] })
  while (j < m) out.push({ kind: "add", text: b[j++] })
  return out
}

/** Added and removed lines, coloured. */
export function Lines({ before, after }: { before: string; after: string }) {
  const lines = changedLines(before, after)
  const added = lines.filter((l) => l.kind === "add").length
  const removed = lines.filter((l) => l.kind === "del").length
  if (!lines.length) return <p className="px-3 py-2 text-xs text-muted-foreground">No lines changed.</p>
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">{added} added · {removed} removed</p>
      <div className="max-h-96 overflow-auto py-1 font-mono text-xs leading-5 scrollbar-thin">
        <div className="w-max min-w-full">
          {lines.map((l, n) => (
            <div key={n} className={cn("flex px-3 whitespace-pre", l.kind === "add" && "bg-good/12", l.kind === "del" && "bg-destructive/12")}>
              <span className="w-4 shrink-0 text-muted-foreground select-none">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
              <span>{l.text || " "}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
