import assert from "node:assert/strict"
import { test } from "node:test"

import { matchingTemplates, templateModels, templateName, templateProblem, templateProject, triggerLabel, type Template } from "./src/lib/templates.ts"

test("browse, then prefill a portable template without replacing an existing agent", () => {
  const nightly: Template = {
    id: "built-in:nightly", name: "Nightly tests", source: "built-in", category: "Code health",
    about: "Run the full suite", uses: ["Git", "Project test runner"], project: true, cost: "Depends on test output",
    goal: "Run tests", every: 1440, trigger: "daily", at: "02:00", action: "turn", instructions: "Report evidence", by: "",
  }
  const team: Template = { ...nightly, id: "team:nightly", source: "team", by: "Teammate" }
  assert.deepEqual(matchingTemplates([nightly, team], "built-in", "runner NIGHTLY"), [nightly])
  assert.deepEqual(matchingTemplates([nightly, team], "team", "teammate"), [team])
  assert.deepEqual(matchingTemplates([nightly, team], "community", ""), [])
  assert.equal(triggerLabel(nightly), "Daily at 02:00")
  assert.equal(triggerLabel({ ...nightly, trigger: "ci", action: "ticket" }), "On CI failure · Files a ticket")
  assert.equal(triggerLabel({ ...nightly, trigger: "interval", every: 10080 }), "Weekly")
  const name = templateName(nightly, [{ name: "nightly-tests" }, { name: "nightly-tests-2" }])
  assert.equal(name, "nightly-tests-3")
  const projects = [{ path: "/site" }, { path: "/api" }]
  assert.equal(templateProject(projects, "/api"), "/api")
  assert.equal(templateProject(projects, "/old"), "")
  assert.equal(templateProject(projects.slice(0, 1), ""), "/site")
  const draft = { ...nightly, name, goal: "Run only the unit tests", at: "03:15" }
  assert.equal(templateProblem(nightly, draft, "/site", false), "")
  assert.match(templateProblem(nightly, draft, "", false), /project/)
  assert.match(templateProblem(nightly, { ...draft, at: "24:00" }, "/site", false), /time/)
  assert.match(templateProblem(nightly, draft, "/site", true), /name/)
  assert.deepEqual(templateModels([
    { tool: "claude", signed_in: false, models: [] },
    { tool: "codex", signed_in: true, models: [{ id: "old", name: "Old", older: true }] },
    { tool: "grok", signed_in: true, models: [{ id: "", name: "Grok Build default" }] },
  ]).map((m) => m.key), ["codex:", "grok:"])
})
