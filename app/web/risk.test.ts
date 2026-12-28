import assert from "node:assert/strict"
import { test } from "node:test"

import { byRisk, outcomeWords, riskClass, sortByRisk, type Risk } from "./src/lib/risk.ts"

const low: Risk = { tier: "low", why: ["10 lines"] }
const high: Risk = { tier: "high", why: ["10 lines", "touches CI"] }
const medium: Risk = { tier: "medium", why: ["200 lines"] }

test("rows sort highest risk first and keep their order within a tier", () => {
  const rows = [{ n: 1, risk: low }, { n: 2 }, { n: 3, risk: high }, { n: 4, risk: medium }, { n: 5, risk: high }]
  assert.deepEqual(sortByRisk(rows, "risk").map((r) => r.n), [3, 5, 4, 1, 2])
  assert.deepEqual(sortByRisk(rows, "newest").map((r) => r.n), [1, 2, 3, 4, 5])
  assert.ok(byRisk(high, low) < 0 && byRisk(undefined, low) > 0)
})

test("tiers and outcomes read in plain words", () => {
  assert.equal(riskClass("high"), "text-destructive")
  assert.equal(riskClass("low"), "text-good")
  assert.equal(outcomeWords({ merged: 4, "sent back": 1, reverted: 0 }), "4 merged, 1 sent back")
  assert.equal(outcomeWords({ merged: 0, "sent back": 0, reverted: 0 }), "none yet")
})
