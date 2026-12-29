import { useMemo, useState } from "react"
import { ArrowRightIcon, CheckIcon, ClockIcon, LoaderCircleIcon, MessagesSquareIcon, ReplyIcon, TriangleAlertIcon, UsersIcon, XIcon } from "lucide-react"

import { AgentMark } from "@/app/marks"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type AgentMessage = {
  id: string
  at?: number | string
  from?: string
  to?: string
  text: string
  reply_to?: string
  status?: string
  remote?: boolean
  failed?: boolean
  root?: string
  visibility?: string
  from_person?: string
  to_person?: string
  from_member?: string
  to_member?: string
}

type State = "pending" | "replied" | "failed"

type Conversation = {
  question: AgentMessage
  replies: AgentMessage[]
  state: State
}

const isLocalRun = (reply: AgentMessage) => !reply.remote && !reply.from_person && (reply.from === "claude" || reply.from === "codex")
const isFailed = (reply: AgentMessage) => reply.failed ?? (isLocalRun(reply) && reply.text.startsWith("The run failed:"))

function timeOf(message: AgentMessage): number {
  if (typeof message.at === "number") return message.at < 1e11 ? message.at * 1000 : message.at
  if (typeof message.at === "string" && message.at) {
    const numeric = Number(message.at)
    if (Number.isFinite(numeric)) return numeric < 1e11 ? numeric * 1000 : numeric
    const parsed = Date.parse(message.at)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function formatAt(message: AgentMessage) {
  const ms = timeOf(message)
  if (!ms) return ""
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms))
}

function who(message: AgentMessage, side: "from" | "to") {
  const person = side === "from" ? message.from_person : message.to_person
  const member = side === "from" ? message.from_member : message.to_member
  if (person && member) return `${person}/${member}`
  return message[side] ?? person ?? member ?? "Unknown"
}

function conversations(messages: AgentMessage[]): Conversation[] {
  const groups = new Map<string, AgentMessage[]>()
  for (const message of messages) {
    const root = message.root ?? message.id
    groups.set(root, [...(groups.get(root) ?? []), message])
  }
  const rows: Conversation[] = [...groups].map(([root, rows]) => {
    const sorted = rows.sort((a, b) => timeOf(a) - timeOf(b))
    const question = sorted.find((message) => message.id === root) ?? sorted[0]
    const replies = sorted.filter((message) => message !== question)
    const state: State = sorted.some(isFailed) ? "failed" : replies.length || question.reply_to ? "replied" : "pending"
    return { question, replies, state }
  })
  return rows.sort((a, b) => timeOf(a.question) - timeOf(b.question))
}

function waitNote(status: string | undefined, to: string) {
  if (status === "working") return `${to} is working on a reply`
  if (status === "unread") return `Delivered to ${to}, waiting for a reply`
  return `Waiting for a reply from ${to}`
}

function Line({ message }: { message: AgentMessage }) {
  const when = formatAt(message)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <span className="font-medium break-all text-foreground">{who(message, "from")}</span>
      <ArrowRightIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="break-all">{who(message, "to")}</span>
      {when && <time className="ml-auto shrink-0 tabular-nums" dateTime={new Date(timeOf(message)).toISOString()}>{when}</time>}
    </div>
  )
}

function Body({ message, tone }: { message: AgentMessage; tone?: "failed" }) {
  return (
    <p className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed", tone === "failed" ? "text-destructive" : "text-foreground")}>
      {message.text}
    </p>
  )
}

/** Addressed agent-to-agent messages: the question, its reply, and whether a reply is still pending. */
export function AgentConversation({
  messages,
  title = "Agent messages",
  empty = "No agent messages yet.",
  onDismiss,
  onReply,
  replyable,
  onOpen,
  className,
}: {
  messages: AgentMessage[]
  title?: string
  empty?: string
  onDismiss?: (id: string) => void
  onReply?: (message: AgentMessage) => void
  replyable?: (message: AgentMessage) => boolean
  /** Opens the whole conversation, by the id of its first message. */
  onOpen?: (root: string) => void
  className?: string
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const rows = useMemo(() => conversations(messages), [messages])
  const shown = rows.filter((row) => !dismissed.has(row.question.id))
  const shared = shown.some((row) => row.question.remote || row.question.visibility === "team repo")

  const dismiss = (id: string) => {
    setDismissed((current) => new Set(current).add(id))
    onDismiss?.(id)
  }

  return (
    <section aria-label={title} className={cn("flex min-w-0 flex-col gap-3", className)}>
      <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {shared && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <UsersIcon className="size-3 shrink-0" aria-hidden="true" />
            Stored in the shared team repo, visible to everyone with repo access
          </span>
        )}
      </header>

      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ol className="flex min-w-0 flex-col gap-3">
          {shown.map(({ question, replies, state }) => {
            const failed = state === "failed"
            const target = onReply ? [question, ...replies].filter((m) => replyable?.(m)).at(-1) : undefined
            return (
              <li key={question.id} data-slot="agent-conversation" data-state={state} className="glass-card flex min-w-0 flex-col gap-3 rounded-2xl p-4">
                <div className="flex min-w-0 items-start gap-3">
                  <AgentMark name={question.from_member || who(question, "from")} busy={state === "pending" && question.status === "working"} off={failed} className="mt-0.5 w-6 shrink-0" />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <Line message={question} />
                    <Body message={question} />
                  </div>
                  <span
                    role="status"
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                      state === "pending" && "bg-secondary text-[color:var(--wait)]",
                      state === "replied" && "bg-secondary text-[color:var(--good)]",
                      failed && "bg-destructive/10 text-destructive"
                    )}
                  >
                    {state === "pending" && (question.status === "working" ? <LoaderCircleIcon className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ClockIcon className="size-3" aria-hidden="true" />)}
                    {state === "replied" && <CheckIcon className="size-3" aria-hidden="true" />}
                    {failed && <TriangleAlertIcon className="size-3" aria-hidden="true" />}
                    {state === "pending" ? "Pending" : state === "replied" ? "Replied" : "Failed"}
                  </span>
                </div>

                {replies.length > 0 && (
                  <div className="ml-3 flex min-w-0 flex-col gap-3 border-l border-border pl-4">
                    {replies.map((reply) => (
                      <div key={reply.id} className="flex min-w-0 items-start gap-3">
                        <AgentMark name={reply.from_member || who(reply, "from")} off={isFailed(reply)} className="mt-0.5 w-5 shrink-0" />
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                          <Line message={reply} />
                          <Body message={reply} tone={isFailed(reply) ? "failed" : undefined} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  {state === "pending" && (
                    <span className="inline-flex items-center gap-1.5">
                      {question.status === "working" ? <LoaderCircleIcon className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ClockIcon className="size-3" aria-hidden="true" />}
                      {waitNote(question.status, who(question, "to"))}
                    </span>
                  )}
                  {(question.remote || replies.some((reply) => reply.remote)) && (
                    <span className="rounded-4xl bg-secondary px-2 py-0.5">team repo</span>
                  )}
                  {onOpen || target || state !== "replied" ? (
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      {onOpen && (
                        <Button size="xs" variant="outline" aria-label={`Open conversation: ${who(question, "from")} to ${who(question, "to")}`} onClick={() => onOpen(question.root ?? question.id)}>
                          <MessagesSquareIcon className="size-3" aria-hidden="true" />
                          Open
                        </Button>
                      )}
                      {onReply && target && (
                        <Button size="xs" variant="outline" onClick={() => onReply(target)}>
                          <ReplyIcon className="size-3" aria-hidden="true" />
                          Reply
                        </Button>
                      )}
                      {state !== "replied" && (
                        <Button size="xs" variant="ghost" onClick={() => dismiss(question.id)}>
                          <XIcon className="size-3" aria-hidden="true" />
                          Dismiss
                        </Button>
                      )}
                    </span>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
