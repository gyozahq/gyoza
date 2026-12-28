import assert from "node:assert/strict"
import { test } from "node:test"

import type { Level, Plan, Project } from "./src/lib/gyoza.ts"
import { ADVANCED, doneCount, firstRun, inUse, mark, mergeStart, seen, shown, skipped, STARTER_TITLE, steps, turn } from "./src/lib/onboarding.ts"

const plan = (over: Partial<Plan>): Plan => ({ tool: "claude", name: "Claude Code", installed: false, signed_in: false, plan: "", models: [], efforts: [], ...over })
const project = (path: string, chats = 0): Project => ({ path, name: path.split("/").pop()!, time: 0, chats: Array.from({ length: chats }, (_, i) => ({ id: String(i), tool: "claude", cwd: path, title: "", time: 0 })) })
const loose = (path: string) => path.endsWith("/.gyoza/chats")
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } }

test("a new person walks the four first-run steps, then the page stops opening by itself", () => {
  let s = steps({ plans: [plan({}), plan({ tool: "codex", installed: true })], projects: [project("/h/.gyoza/chats", 2)], seen: false, loose })
  assert.deepEqual(s, { agent: false, project: false, task: true, seen: false })
  assert.equal(doneCount(s), 1)
  assert.equal(firstRun(s, false), true)

  s = steps({ plans: [plan({ installed: true, signed_in: true })], projects: [project("/h/app")], seen: false, loose })
  assert.deepEqual(s, { agent: true, project: true, task: false, seen: false })
  assert.equal(firstRun(s, false), true)
  assert.equal(firstRun(s, true), false, "Skip for now keeps it closed")

  s = steps({ plans: [plan({ signed_in: true })], projects: [project("/h/app", 1)], seen: true, loose })
  assert.equal(doneCount(s), 4)
  assert.equal(firstRun(s, false), false)

  // A custom provider counts as a connected agent.
  assert.equal(steps({ plans: [plan({ models: [{ id: "acme/m1", name: "m1" }] })], projects: [], seen: false, loose }).agent, true)
  // Nothing read yet is nothing done.
  assert.equal(doneCount(steps({ seen: false, loose })), 0)
})

const level = (facts = 0): Level => ({ scope: "you", label: "You", files: [], memory: { profile: {}, facts: Array.from({ length: facts }, () => ({ content: "x" })), episodes: [], notes: [] } })

test("empty advanced pages start under More, and pages already in use stay where they are", () => {
  const s = memory()
  assert.deepEqual(ADVANCED.map(([k]) => k), ["knowledge", "learning", "team", "host", "vault"])

  // A new person: nothing set up, so everything waits under More.
  const fresh = inUse({ levels: [level()], learning: { on: false }, places: { person: "me", teams: [], places: [] },
    workspace: { name: "w", me: { name: "me" }, space: "", synced: 0, members: [{ name: "me", role: "owner", joined: 0, you: true }] },
    devices: { on: false, address: "", devices: [] }, vault: { keychain: true, names: [] } })
  assert.deepEqual(fresh, [])
  assert.deepEqual(shown(fresh, s), [])

  // Someone who already uses memory, learning, a team, a paired phone and the vault keeps every page.
  const used = inUse({ levels: [level(2)], learning: { on: true }, places: { person: "me", teams: ["core"], places: [] },
    devices: { on: true, address: "", devices: [{ id: "p", name: "Phone", added: 0, seen: 0 }] }, vault: { keychain: true, names: [{ name: "KEY", scope: "all" }] } })
  assert.deepEqual(used, ["knowledge", "learning", "team", "host", "vault"])
  assert.deepEqual(shown(used, s), used)

  // Switches win over what is in use, both ways.
  turn("team", true, s)
  assert.deepEqual(shown(fresh, s), ["team"])
  turn("vault", false, s)
  assert.deepEqual(shown(used, s), ["knowledge", "learning", "team", "host"])
  turn("team", false, s)
  assert.deepEqual(shown(fresh, s), [])
})

test("skip and seen are remembered", () => {
  const s = memory()
  assert.equal(skipped(s), false)
  mark("skipped", s)
  mark("seen", s)
  assert.equal(skipped(s), true)
  assert.equal(seen(s), true)
})

test("starter task has a short title and the engine's first-run state wins", () => {
  assert.equal(STARTER_TITLE, "Explain this project")
  assert.ok(STARTER_TITLE.length < 30)
  assert.deepEqual(mergeStart(undefined, false, false), { seen: false, skipped: false })
  assert.deepEqual(mergeStart({ seen: true, skipped: true }, false, false), { seen: true, skipped: true })
  assert.deepEqual(mergeStart({ seen: false, skipped: false }, true, true), { seen: true, skipped: true })
})
