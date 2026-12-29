// What an agent-pair conversation is made of, how the engine's message rows map onto it, and where a message's
// server-resolved references sit in its text.

/** `mark` seeds the agent's colour: an own agent keeps one whether it is reached as "claude" or "ana/claude". */
export type AgentRef = { id: string; name: string; avatar?: string; owner: "me" | "teammate" | "unknown"; href?: string; mark?: string }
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

type Side = { agent: string; person?: string; member?: string }

/**
 * The viewer's agent and the other one, from a conversation's first message. Ids stay the engine's qualified ones.
 * An agent is "Your X" only when its row names the viewer ("you" included) or is a local row with no person, and
 * "Bo's X" only when the row names Bo. A teammate row that names no one is not claimed by either side.
 */
export function participantsOf(
  first: { from: string; to: string; from_person?: string; to_person?: string; from_member?: string; to_member?: string; remote?: boolean },
  me: string | string[],
  nameOf: (member: string) => string,
  homeOf: (member: string) => string | undefined,
  personName: (handle: string) => string | undefined = () => undefined,
): [AgentRef, AgentRef] {
  const names = [me].flat().filter(Boolean)
  const mine = (person?: string) => !!person && (names.includes(person) || person.toLowerCase() === "you")
  const side = (agent: string, person?: string, member?: string): Side => ({ agent, person, member: member ?? agent.split("/").pop() ?? agent })
  const from = side(first.from, first.from_person, first.from_member)
  const to = side(first.to, first.to_person, first.to_member)
  const sender = !first.from_person ? !first.remote || !first.to_person || !mine(first.to_person) : mine(first.from_person)
  const [near, far] = sender ? [from, to] : [to, from]
  const ref = (a: Side): AgentRef => {
    const base = nameOf(a.member!)
    const verifiedMine = mine(a.person) || (!a.person && !first.remote)
    if (verifiedMine) return { id: a.agent, name: `Your ${base}`, owner: "me", mark: a.member, href: homeOf(a.member!) }
    if (a.person) return { id: a.agent, name: `${personName(a.person) ?? a.person}'s ${base}`, owner: "teammate", mark: a.agent }
    return { id: a.agent, name: base, owner: "unknown", mark: a.agent }
  }
  return [ref(near), ref(far)]
}
