/** A change's risk tier from the engine: its size, the paths it touches and its tests. */
export type RiskTier = "low" | "medium" | "high"
export type Risk = { tier: RiskTier; why: string[] }
/** Review outcomes per agent and tier, as the engine's ledger counts them. */
export type Ledger = Record<string, Record<string, { merged: number; "sent back": number; reverted: number }>>
export type RiskOrder = "newest" | "risk"

export const RISK_WORDS: Record<RiskTier, string> = { low: "Low risk", medium: "Medium risk", high: "High risk" }
const RANK: Record<RiskTier, number> = { high: 0, medium: 1, low: 2 }

export const riskClass = (tier?: RiskTier) =>
  tier === "high" ? "text-destructive" : tier === "medium" ? "text-wait" : "text-good"

/** Highest risk first; a change with no tier goes last. */
export const byRisk = (a?: Risk, b?: Risk) => (a ? RANK[a.tier] : 3) - (b ? RANK[b.tier] : 3)

/** Rows in the chosen order: newest as given, or highest risk first and newest within a tier. */
export function sortByRisk<T extends { risk?: Risk }>(rows: T[], order: RiskOrder): T[] {
  return order === "risk" ? [...rows].sort((a, b) => byRisk(a.risk, b.risk)) : rows
}

/** One line for an agent's outcomes in one tier, such as "4 merged, 1 sent back". */
export function outcomeWords(counts: { merged: number; "sent back": number; reverted: number }): string {
  const parts = (["merged", "sent back", "reverted"] as const).filter((k) => counts[k]).map((k) => `${counts[k]} ${k}`)
  return parts.join(", ") || "none yet"
}
