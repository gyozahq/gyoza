import assert from "node:assert/strict"
import { test } from "node:test"

import { add, arranged, change, loadLayout, move, open,next, panes, parse, remove, savedChat, type Tree } from "./src/lib/layout.ts"

test("two chats and a terminal can be split, moved, closed and read back", () => {
  const chat: Tree = { id: "a", kind: "page", path: "/" }
  let tree = add(chat, "a", "right", { id: "b", kind: "page", path: "/thread/x" })
  tree = add(tree, "b", "down", { id: "t", kind: "terminal", folder: "/p" })
  assert.deepEqual(panes(tree).map((p) => p.id), ["a", "b", "t"])
  assert.equal(next(tree, "t", "up")?.id, "b")
  assert.equal(next(tree, "t", "left")?.id, "a")

  tree = move(tree, "t", "a", "left")
  assert.deepEqual(panes(tree).map((p) => p.id), ["t", "a", "b"])
  assert.deepEqual(parse(JSON.parse(JSON.stringify(tree))), tree)

  const resized = change(tree, tree.id, (split) => ({ ...split, sizes: [20, 35, 45] }))
  const stored = JSON.parse(JSON.stringify(resized))
  assert.deepEqual(loadLayout(stored, true), resized)
  const web = loadLayout(stored, false)!
  assert.deepEqual(panes(web).map((p) => p.id), ["a", "b"])
  assert.deepEqual("sizes" in web && web.sizes, [43.75, 56.25])
  assert.equal(loadLayout({ id: "t", kind: "terminal", folder: "/p" }, false), undefined)

  // Moving the pane that created a three-way split can leave its old branch in place.
  const nested = move(add(add(chat, "a", "right", { id: "b", kind: "page", path: "/thread/x" }),
    "b", "right", { id: "c", kind: "file", folder: "/p" }), "b", "a", "down")
  assert.ok("kids" in nested && "kids" in nested.kids[0])
  assert.notEqual(nested.id, nested.kids[0].id)

  const fresh = add({ id: "draft", kind: "page", path: "/thread/new%3A1" }, "draft", "down",
    { id: "run", kind: "run", folder: "/p", thread: "new:1" })
  assert.deepEqual(panes(savedChat(fresh, "new:1", "/thread/tool%3Aa%2Fb")), [
    { id: "draft", kind: "page", path: "/thread/tool%3Aa%2Fb" },
    { id: "run", kind: "run", folder: "/p", thread: "tool:a/b" },
  ])

  // An empty half is filled by what is opened next, and a shell is never replaced.
  const cut = add(chat, "a", "right", { id: "e", kind: "empty", folder: "/p", from: "a" })
  assert.equal(arranged(chat), false)
  assert.equal(arranged(cut), true)
  assert.deepEqual(parse(JSON.parse(JSON.stringify(cut))), cut)
  const y = { id: "y", kind: "page", path: "/thread/y" } as const
  assert.deepEqual(panes(open(cut, "e", y).tree).map((p) => p.id), ["a", "y"])
  assert.equal(open(cut, "e", { ...y, path: "/" }).id, "a")
  assert.deepEqual(panes(open({ id: "t", kind: "terminal", folder: "/p" }, "t", y).tree).map((p) => p.id), ["t", "y"])

  assert.deepEqual(remove(remove(tree, "t")!, "b"), chat)
  assert.equal(parse({ id: "x", dir: "row", kids: [chat], sizes: [100] }), undefined)
})
