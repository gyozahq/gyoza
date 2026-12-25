import assert from "node:assert/strict"
import { test } from "node:test"

import { add, move, next, panes, parse, remove, type Tree } from "./src/lib/layout.ts"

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

  assert.deepEqual(remove(remove(tree, "t")!, "b"), chat)
  assert.equal(parse({ id: "x", dir: "row", kids: [chat], sizes: [100] }), undefined)
})
