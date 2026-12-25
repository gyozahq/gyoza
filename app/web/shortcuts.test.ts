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

beforeEach(() => {
  store.clear()
  reset()
})

const key = (init: Partial<KeyboardEvent> & { code: string; key: string }) =>
  ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init }) as KeyboardEvent

test("the list, handler and settings share one default table", () => {
  assert.equal(binding("search").code, "KeyK")
  assert.equal(binding("paneCutRight").code, "KeyD")
  assert.equal(binding("paneCutRight").shift, false)
  assert.equal(binding("paneCutDown").shift, true)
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
