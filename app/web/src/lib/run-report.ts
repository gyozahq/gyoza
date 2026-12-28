import type { RunReport } from "./gyoza.ts"

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** The full counts of a report, also for one saved before counts were kept. */
export function reportCounts(r: RunReport) {
  return r.counts ?? { commands: r.commands.length, files: r.files.length, network: r.network.length, refused: r.refused.length }
}

/** A report as one sentence, the same as `report.line` in the engine. */
export function reportLine(r: RunReport) {
  const n = reportCounts(r)
  const bits = [n.commands ? `ran ${many(n.commands, "command")}` : "ran no commands", n.files ? `changed ${many(n.files, "file")}` : "changed no files"]
  if (n.network) bits.push(`used ${r.network.slice(0, 3).join(", ")}`)
  if (typeof r.cost === "number") bits.push(`cost $${r.cost.toFixed(2)}`)
  const text = bits.join(", ")
  return text[0].toUpperCase() + text.slice(1) + "." + (n.refused ? ` Refused ${many(n.refused, "time")}: ${r.refused[0].slice(0, 80)}` : "")
}
