import assert from "node:assert/strict"
import { test } from "node:test"

import { picks } from "./src/lib/pick.ts"

test("the empty half lists terminal, installed agents, then the rest, and typing filters", () => {
  const list = picks({
    desktop: true,
    plans: [
      { tool: "codex", name: "Codex", installed: true },
      { tool: "claude", name: "Claude", installed: true },
      { tool: "grok", name: "Grok Build", installed: false },
    ],
    threads: [{ id: "t1", title: "Login form" }],
    agents: [{ name: "reviewer" }],
    query: "",
  })
  assert.deepEqual(list.map((item) => item.title), ["Terminal", "New Claude chat", "New Codex chat", "Changes", "Files", "Login form", "reviewer"])
  assert.deepEqual(picks({
    desktop: true,
    plans: [{ tool: "claude", name: "Claude", installed: true }],
    threads: [{ id: "t1", title: "Login form" }],
    agents: [{ name: "reviewer" }],
    query: "log",
  }).map((item) => item.title), ["Login form"])
})
