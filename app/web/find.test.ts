import assert from "node:assert/strict"
import { test } from "node:test"

import { matches, rank, replyMarkdown } from "./src/lib/find.ts"
import type { Turn } from "./src/lib/gyoza.ts"

const turn = (request: string, reply: string, tool?: string): Turn => ({
  time: "", request, cwd: "",
  steps: [
    ...(tool ? [{ t: "tool" as const, name: "Bash", input: { command: tool }, out: tool }] : []),
    { t: "text" as const, text: reply },
  ],
})

test("finds text in a turn past the first screen of a long thread", () => {
  const turns = Array.from({ length: 32 }, (_, i) => turn(`Turn ${i}`, i === 30 ? "Later reply with hidden-reply-needle." : `Reply ${i}`))
  const hits = matches(turns, "hidden-reply-needle")
  assert.equal(hits.length, 1)
  assert.equal(hits[0].turn, 30)
  assert.equal(hits[0].where, "reply")
  assert.deepEqual(matches(turns.slice(0, 12), "hidden-reply-needle"), [])
})

test("finds text that lives only in a collapsed tool call", () => {
  const turns = [turn("Look", "Done.", "echo hidden-tool-needle")]
  const hits = matches(turns, "hidden-tool-needle")
  assert.ok(hits.length >= 1)
  assert.ok(hits.every((h) => h.where === "tool" && h.turn === 0))
})

test("copy uses the original reply Markdown", () => {
  assert.equal(replyMarkdown(turn("Hi", "The first file is **README**.")), "The first file is **README**.")
})

test("typing matches the starts of words, best first", () => {
  assert.deepEqual(["Codex", "Saved draft", "Draft the page"].map((label) => rank("d", label)), [-1, 1, 0])
})
