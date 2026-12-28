import assert from "node:assert/strict"
import { test } from "node:test"

import { reportLine } from "./src/lib/run-report.ts"

test("a run's report reads as one sentence with what it was refused", () => {
  const r = { commands: ["npm test"], files: ["a.py", "b.py"], network: ["web search"], refused: [], tools: { Bash: 1 }, cost: 0.1234 }
  assert.equal(reportLine(r), "Ran 1 command, changed 2 files, used web search, cost $0.12.")
  const counted = { ...r, refused: ["Bash: permission denied"], cost: null, counts: { commands: 40, files: 2, network: 1, refused: 1 } }
  assert.equal(reportLine(counted), "Ran 40 commands, changed 2 files, used web search. Refused 1 time: Bash: permission denied")
  assert.equal(reportLine({ commands: [], files: [], network: [], refused: [], tools: {}, cost: null }), "Ran no commands, changed no files.")
})
