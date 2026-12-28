import assert from "node:assert/strict"
import { test } from "node:test"

import { madeAgents, projectAgents, turnsRun } from "./src/lib/agents.ts"
import type { Agent } from "./src/lib/gyoza.ts"

const agent = (name: string, more: Partial<Agent> = {}) => ({ name, project: "", ...more }) as Agent

test("project agents are listed under their project and counted", () => {
  const all = [
    agent("research"),
    agent("nightly-check", { project: "/p/site", created: 1 }),
    agent("site-lead", { project: "/p/site", lead: true, created: 2 }),
    agent("docs-lead", { project: "/p/docs", lead: true, auto: true }),
  ]
  assert.deepEqual(projectAgents(all, "/p/site").map((a) => a.name), ["site-lead", "nightly-check"])
  const { own, inProjects } = madeAgents(all)
  assert.deepEqual(own.map((a) => a.name), ["research"])
  assert.deepEqual(inProjects.map((a) => a.name), ["nightly-check", "site-lead"])
  assert.match(turnsRun(false), /gyoza host/)
  assert.doesNotMatch(turnsRun(true), /only/)
})
