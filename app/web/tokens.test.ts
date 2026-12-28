import assert from "node:assert/strict"
import { test } from "node:test"

import { contextFull, contextPercent, contextWarning, contextWords, money, tokenCount, windowCount } from "./src/lib/tokens.ts"

test("the context meter shows how full the window is and warns above 85 percent", () => {
  assert.equal(windowCount(200_000), "200K")
  assert.equal(windowCount(1_000_000), "1M")
  assert.equal(contextPercent(124_000, 200_000), 62)
  assert.equal(contextWords(124_000, 200_000), "Context 62% of 200K")
  assert.equal(contextPercent(0, 200_000), 0)
  assert.equal(contextPercent(500_000, 200_000), 100)
  assert.equal(contextWarning(85), "")
  assert.ok(contextWarning(86).includes("new thread"))
  assert.equal(contextFull(85), false)
  assert.equal(contextFull(86), true)
  assert.equal(tokenCount(1_240), "1k")
  assert.equal(tokenCount(1_200_000), "1.2M")
  assert.equal(money(0.012), "$0.01")
})
