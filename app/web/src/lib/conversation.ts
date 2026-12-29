// What an agent-pair conversation is made of, how the engine's message rows map onto it, and where a message's
// server-resolved references sit in its text.

export type AgentRef = { id: string; name: string; avatar?: string; owner: "me" | "teammate"; href?: string }
/** A span of a message the server matched and the viewer may open. Offsets are UTF-16, `end` exclusive. */
export type MessageRef = { kind: "thread" | "file" | "agent" | "ticket"; id: string; label: string; href: string; start: number; end: number }
export type MessageState = "sent" | "pending" | "working" | "answered" | "failed"
export type ConversationMessage = {
  id: string; from: string; to?: string; at: string; text: string; refs?: MessageRef[]
  state: MessageState; error?: string; replyTo?: string
}

/** A message row as `team messages` returns it. `root` is the oldest known message of its chain, set before paging. */
export type EngineMessage = {
  id: string; at: number; from: string; to: string; text: string
  status: "working" | "unread" | "replied" | ""
  reply_to?: string; root?: string; failed?: boolean; refs?: MessageRef[]
}

/**
 * What a message with no reply shows, by engine status. A question waits for its answer; a reply needs nothing.
 * "working" means the engine reports a run active for it. Failure and answers come from the rows, not from here.
 */
const UNANSWERED: Record<EngineMessage["status"], { question: MessageState; reply: MessageState }> = {
  working: { question: "working", reply: "working" },
  unread: { question: "pending", reply: "sent" },
  "": { question: "pending", reply: "sent" },
  replied: { question: "answered", reply: "answered" },
}

/**
 * The id of the conversation a message belongs to: the engine's root, or else its oldest ancestor in the list.
 * A message whose parent is not in the list starts its own conversation, so nothing is grouped by who is talking.
 */
export function rootOf(byId: Map<string, { id: string; root?: string; reply_to?: string; replyTo?: string }>, id: string): string {
  const given = byId.get(id)?.root
  if (given) return given
  const seen = new Set<string>()
  let at = id
  for (;;) {
    seen.add(at)
    const row = byId.get(at)
    const parent = row?.reply_to ?? row?.replyTo
    if (!parent || !byId.has(parent) || seen.has(parent)) return at
    at = parent
  }
}

/** The engine's rows for one conversation, oldest first, in the shape the pane draws. */
export function conversationFromRows(rows: EngineMessage[], conversationId: string): ConversationMessage[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const answered = new Set(rows.flatMap((r) => (r.reply_to ? [r.reply_to] : [])))
  return rows
    .filter((r) => rootOf(byId, r.id) === conversationId)
    .sort((a, b) => a.at - b.at)
    .map((r) => ({
      id: r.id,
      from: r.from,
      to: r.to,
      at: new Date(r.at * 1000).toISOString(),
      text: r.text,
      refs: r.refs,
      replyTo: r.reply_to,
      state: r.failed ? "failed" : answered.has(r.id) ? "answered" : UNANSWERED[r.status][r.reply_to ? "reply" : "question"],
    }))
}

export type Segment = { text: string; ref?: MessageRef }

/**
 * Cuts a message into plain text and reference spans. Only spans the server sent become references;
 * one that is out of range, empty or overlaps an earlier one is dropped and its text stays plain.
 */
export function segments(text: string, refs: MessageRef[] = []): Segment[] {
  const usable = refs
    .filter((r) => Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end > r.start && r.end <= text.length && !!r.href)
    .sort((a, b) => a.start - b.start)
  const out: Segment[] = []
  let at = 0
  for (const ref of usable) {
    if (ref.start < at) continue
    if (ref.start > at) out.push({ text: text.slice(at, ref.start) })
    out.push({ text: text.slice(ref.start, ref.end), ref })
    at = ref.end
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at) })
  return out
}
