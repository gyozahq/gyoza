import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"

const store = new Map<string, string>()
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)) },
    removeItem: (k: string) => { store.delete(k) },
  },
})

const { binding, bindings, closeOnEscape, closeTop, format, matches, problem, rebind, reset } = await import("./src/app/shortcuts.ts")
const { filterPalette, paletteCommands, SETTINGS_TABS, settingsTab } = await import("./src/app/palette.ts")

beforeEach(() => {
  store.clear()
  reset()
})

const key = (init: Partial<KeyboardEvent> & { code: string; key: string }) =>
  ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init }) as KeyboardEvent

test("the list, handler and settings share one default table", () => {
  assert.equal(binding("search").code, "KeyK")
  for (const [id, shortcut] of Object.entries(bindings())) {
    if (id.startsWith("pane")) assert.equal(problem(id as keyof ReturnType<typeof bindings>, shortcut), "")
  }
  assert.equal(format(binding("shortcuts")), format(bindings().shortcuts))
  assert.equal(matches(key({ code: "Slash", key: "/", metaKey: true }), binding("shortcuts")), true)
})

test("a rebind is kept, and the old keys no longer match", () => {
  const next = { code: "KeyP", key: "p", meta: true, shift: true, alt: false }
  assert.equal(rebind("search", next), "")
  assert.equal(binding("search").code, "KeyP")
  assert.equal(matches(key({ code: "KeyK", key: "k", metaKey: true }), binding("search")), false)
  assert.equal(matches(key({ code: "KeyP", key: "p", metaKey: true, shiftKey: true }), binding("search")), true)
  assert.equal(JSON.parse(store.get("shortcuts")!).search.code, "KeyP")
})

test("reset restores the default binding", () => {
  rebind("search", { code: "KeyP", key: "p", meta: true, shift: true, alt: false })
  reset("search")
  assert.equal(binding("search").code, "KeyK")
  assert.equal(store.has("shortcuts"), false)
})

test("a clash is refused and named", () => {
  const why = rebind("search", binding("settings"))
  assert.match(why, /Settings/)
  assert.equal(binding("search").code, "KeyK")
})

test("a plain letter is refused so typing still works", () => {
  assert.match(problem("search", { code: "KeyA", key: "a", meta: false, shift: false, alt: false }), /Command or Control/)
})

test("Esc closes what was opened last, and only then has nothing left to close", () => {
  const closed: string[] = []
  const find = closeOnEscape(() => { closed.push("find"); find() })
  const list = closeOnEscape(() => { closed.push("list"); list() })
  assert.deepEqual([closeTop(), closeTop(), closeTop()], [true, true, false])
  assert.deepEqual(closed, ["list", "find"])
})

const fullPalette = {
  mac: true,
  hasPulls: true,
  templates: [{ id: "triage", name: "Issue triage", about: "Sorts issues", path: "/templates/triage" }],
  learning: true,
  thread: {
    id: "claude:abc",
    saved: true,
    handoff: [{ tool: "codex" as const, name: "Codex" }],
    pr: { number: 12, title: "Fix the menu", url: "https://example.com/pr/12" },
    watching: false,
  },
}

test("the palette lists every action with its shortcut and hides Mac-only ones on a phone", () => {
  const mac = paletteCommands(fullPalette)
  for (const id of [
    "newChat", "newAgent", "newAgent:triage", "addProject", "showCode", "openPr", "watchPr", "handoff:codex",
    "toggleTheme", "stopLearning", "needs", "pulls", "settings:general", "settings:devices", "settings:vault",
  ]) assert.ok(mac.some((c) => c.id === id), id)
  assert.equal(mac.find((c) => c.id === "newChat")?.shortcut, "newThread")
  assert.equal(mac.find((c) => c.id === "settings:connections")?.shortcut, "settings")
  assert.equal(mac.find((c) => c.id === "threads")?.title, "All chats")

  const phone = paletteCommands({ ...fullPalette, mac: false })
  assert.equal(phone.some((c) => c.macOnly), false)
  for (const id of ["showCode", "startLearning", "stopLearning", "settings:vault", "newAgent", "newAgent:triage"]) assert.equal(phone.some((c) => c.id === id), false, id)
  for (const id of ["newChat", "addProject", "openPr", "watchPr", "handoff:codex", "toggleTheme", "needs", "settings:general"]) {
    assert.ok(phone.some((c) => c.id === id), id)
  }
})

test("Settings opens on plans, keeps Vault beside Privacy, and old tab links still open", () => {
  assert.deepEqual(SETTINGS_TABS.map(([key]) => key), ["connections", "general", "devices", "team", "usage", "privacy", "vault"])
  assert.equal(settingsTab(), "connections")
  assert.equal(settingsTab("workspace"), "team")
  assert.equal(settingsTab("copies"), "team")
  assert.equal(settingsTab("usage"), "usage")
  assert.equal(settingsTab("nowhere"), "connections")
  const titles = paletteCommands({ mac: true }).filter((c) => c.group === "Settings").map((c) => c.title)
  assert.deepEqual(titles.slice(0, 2), ["Plans and connections", "General"])
  assert.ok(titles.includes("Team and copies"))
})

test("palette typing filters actions by title and keywords", () => {
  const all = paletteCommands(fullPalette)
  assert.deepEqual(filterPalette(all, "toggle theme").map((c) => c.id), ["toggleTheme"])
  assert.ok(filterPalette(all, "add folder").some((c) => c.id === "addProject"))
  assert.ok(filterPalette(all, "new agent").some((c) => c.id === "newAgent:triage"))
  assert.ok(filterPalette(all, "watch pull").some((c) => c.id === "watchPr"))
  assert.ok(filterPalette(all, "settings").every((c) => c.group === "Settings"))
  assert.deepEqual(filterPalette(all, "no such action"), [])
})

test("thread commands follow the open thread, its pull request and learning state", () => {
  const bare = paletteCommands({ mac: true, learning: false })
  assert.ok(bare.some((c) => c.id === "startLearning"))
  assert.equal(bare.some((c) => c.id === "stopLearning" || c.id === "openPr" || c.id === "watchPr" || c.id.startsWith("handoff:") || c.id === "pulls"), false)
  const watching = paletteCommands({ ...fullPalette, thread: { ...fullPalette.thread, watching: true } })
  assert.ok(watching.find((c) => c.id === "watchPr")?.title.startsWith("Stop watching"))
})

test("Open in your editor is on the desktop app for a thread with a folder", () => {
  const withFolder = { ...fullPalette, desktop: true, thread: { ...fullPalette.thread, folder: "/tmp/app" } }
  assert.ok(paletteCommands(withFolder).some((c) => c.id === "openEditor"))
  assert.equal(paletteCommands({ ...withFolder, desktop: false }).some((c) => c.id === "openEditor"), false)
  assert.equal(paletteCommands({ ...withFolder, mac: false }).some((c) => c.id === "openEditor"), false)
  assert.equal(paletteCommands({ ...withFolder, thread: { ...fullPalette.thread, folder: "" } }).some((c) => c.id === "openEditor"), false)
})
