import { useLayoutEffect, useRef } from "react"
import { BotIcon, ClockIcon, CornerDownRightIcon, FileIcon, MessageSquareIcon, TicketIcon, TriangleAlertIcon, XIcon } from "lucide-react"

import { AgentMark } from "@/app/marks"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Message, MessageContent, MessageHeader } from "@/components/ui/message"
import { Skeleton } from "@/components/ui/skeleton"
import { segments, type AgentRef, type ConversationMessage, type MessageRef } from "@/lib/conversation"
import { cn } from "@/lib/utils"

export type { AgentRef, ConversationMessage, MessageRef, MessageState } from "@/lib/conversation"

export type AgentConversationPaneProps = {
  conversationId: string
  origin?: { threadId: string; title: string; href: string }
  /** [0] is the viewer's side, shown on the right. */
  participants: [AgentRef, AgentRef]
  /** Who sent the conversation's first message and when, only when that message is loaded. Tells two conversations of one pair apart without quoting their text. */
  start?: { by: string; at: string }
  messages: ConversationMessage[]
  hasMore: boolean
  status: "loading" | "ready" | "error"
  errorText?: string
  onLoadMore(): void
  onOpenAgent(href: string): void
  /** Opens an in-app address (a reference or the originating thread) without leaving the app. Omit to let links navigate. */
  onNavigate?(href: string): void
  /** Omit when the pane already has a close control of its own. */
  onClose?(): void
}

const KIND: Record<MessageRef["kind"], { name: string; Icon: typeof FileIcon }> = {
  thread: { name: "Thread", Icon: MessageSquareIcon },
  file: { name: "File", Icon: FileIcon },
  agent: { name: "Agent", Icon: BotIcon },
  ticket: { name: "Ticket", Icon: TicketIcon },
}

function when(at: string) {
  const ms = Date.parse(at)
  if (!Number.isFinite(ms)) return ""
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(ms)
}

function Time({ at, className }: { at: string; className?: string }) {
  const text = when(at)
  return text ? <time dateTime={at} className={cn("tabular-nums", className)}>{text}</time> : null
}

function Face({ agent, id, className }: { agent?: AgentRef; id?: string; className?: string }) {
  if (agent?.avatar) return <img src={agent.avatar} alt="" className={cn("size-7 shrink-0 rounded-full object-cover", className)} />
  return <AgentMark name={agent?.mark ?? agent?.id ?? id ?? "?"} className={cn("w-7", agent?.owner === "teammate" && "hue-rotate-180", className)} />
}

/** Lets a plain click on an in-app address stay in the app; modified clicks keep the browser's own behaviour. */
const follow = (href: string, onNavigate?: (href: string) => void) => onNavigate && href.startsWith("/")
  ? (e: React.MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      onNavigate(href)
    }
  : undefined

/** A message's text with the server's references as links. Everything else stays plain text. */
function Body({ message, onNavigate }: { message: ConversationMessage; onNavigate?: (href: string) => void }) {
  return segments(message.text, message.refs).map((part, n) => {
    if (!part.ref) return <span key={n}>{part.text}</span>
    const { name, Icon } = KIND[part.ref.kind]
    return (
      <a
        key={n}
        href={part.ref.href}
        onClick={follow(part.ref.href, onNavigate)}
        title={`${name}: ${part.ref.label}`}
        data-slot="message-ref"
        data-kind={part.ref.kind}
        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-1.5 align-baseline text-[0.8125rem] leading-snug font-medium text-foreground outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">{name}: </span>
        {part.text}
      </a>
    )
  })
}

/**
 * Where a message stands when it is not settled: waiting for a reply, a run reported active for it, or failed.
 * A message that was sent or answered needs no note.
 */
function Note({ message, to }: { message: ConversationMessage; to: string }) {
  if (message.state === "pending") return (
    <p data-slot="message-note" className="flex flex-wrap group-data-[align=end]/message:justify-end items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <ClockIcon className="size-3 shrink-0" aria-hidden="true" />
      <span>Waiting for reply from {to}</span>
    </p>
  )
  if (message.state === "working") return (
    <p data-slot="message-note" className="flex flex-wrap group-data-[align=end]/message:justify-end items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <span className="size-1.5 shrink-0 rounded-full bg-live" aria-hidden="true" />
      <span className="text-foreground">Agent run active for {to}</span>
    </p>
  )
  if (message.state === "failed") return (
    <p data-slot="message-note" className="flex items-start gap-1.5 text-xs text-destructive group-data-[align=end]/message:text-right">
      <TriangleAlertIcon className="mt-px size-3 shrink-0" aria-hidden="true" />
      <span>Failed: {message.error || "Gyoza marked this message as failed and recorded no reason."} <span className="whitespace-nowrap text-muted-foreground">· <Time at={message.at} /></span></span>
    </p>
  )
  return null
}

/** An agent's name in the title: a button that opens it when the viewer may, otherwise plain text. */
function AgentName({ agent, onOpenAgent }: { agent: AgentRef; onOpenAgent(href: string): void }) {
  if (!agent.href) return (
    <span className="self-start whitespace-nowrap">
      {agent.name}
      {agent.owner !== "me" && <span className="sr-only">{agent.owner === "teammate" ? ", a teammate's agent. Only they can open it." : ", an agent whose owner is not known."}</span>}
    </span>
  )
  return (
    <button type="button" aria-label={`Open ${agent.name.replace(/^Your /, "your ")}`} onClick={() => onOpenAgent(agent.href!)}
      className="relative self-start rounded-sm whitespace-nowrap after:absolute after:inset-x-0 after:-inset-y-3 underline decoration-muted-foreground/50 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      {agent.name}
    </button>
  )
}

function Loading() {
  return (
    <div aria-busy="true" className="flex flex-col gap-5">
      <span className="sr-only" role="status">Loading the conversation</span>
      {[0, 1, 2].map((n) => (
        <div key={n} className={cn("flex gap-2", n % 2 && "flex-row-reverse")}>
          <Skeleton className="size-7 rounded-full" />
          <div className={cn("flex w-full flex-col gap-1.5", n % 2 && "items-end")}>
            <Skeleton className="h-3 w-28" />
            <Skeleton className={cn("h-14 rounded-xl", n % 2 ? "w-1/2" : "w-2/3")} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Two agents talking about one task: who said what and when, on two sides, with the thread it came from. */
export function AgentConversationPane({
  conversationId, origin, participants, start, messages, hasMore, status, errorText, onLoadMore, onOpenAgent, onNavigate, onClose,
}: AgentConversationPaneProps) {
  const [mine, other] = participants
  const scroller = useRef<HTMLDivElement>(null)
  const kept = useRef<{ first?: string; last?: string; height: number }>({ height: 0 })
  const byId = new Map(messages.map((m) => [m.id, m]))
  const agent = (id: string) => participants.find((p) => p.id === id)

  // New messages at the end scroll into view; earlier ones loaded at the top keep the reader where they were.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const first = messages[0]?.id, last = messages.at(-1)?.id
    const was = kept.current
    if (was.last === last && was.first !== first && was.first) el.scrollTop += el.scrollHeight - was.height
    else if (was.last !== last) el.scrollTop = el.scrollHeight
    kept.current = { first, last, height: el.scrollHeight }
  }, [messages])

  return (
    <section aria-label={`${mine.name} and ${other.name}`} data-slot="agent-conversation-pane" data-conversation={conversationId} className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start gap-3 border-b border-border px-5 pt-4 pb-3 max-md:px-4">
        <div className="flex shrink-0 items-center pt-0.5" aria-hidden="true">
          <Face agent={mine} />
          <Face agent={other} className="-ml-2" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="flex flex-col text-base font-semibold tracking-tight sm:block"><AgentName agent={mine} onOpenAgent={onOpenAgent} /><span className="max-sm:sr-only"> and </span><AgentName agent={other} onOpenAgent={onOpenAgent} /></h1>
          {origin ? (
            <a href={origin.href} onClick={follow(origin.href, onNavigate)} title={origin.title} data-slot="conversation-origin" className="flex min-w-0 items-center gap-1.5 rounded-sm text-sm font-medium text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
              <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">From the thread </span>
              <span className="truncate">{origin.title}</span>
            </a>
          ) : (
            <p className="text-sm text-muted-foreground">Direct exchange{start && ` · started by ${start.by.replace(/^Your /, "your ")}${when(start.at) ? ` · ${when(start.at)}` : ""}`}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onClose && <Button variant="ghost" size="icon-sm" aria-label="Close conversation" onClick={onClose}><XIcon /></Button>}
        </div>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-5 max-md:px-4">
          {status === "error" && (
            <p role="alert" className="flex items-start gap-1.5 rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {errorText || "Gyoza could not read this conversation."}
            </p>
          )}
          {status === "loading" && !messages.length && <Loading />}
          {status === "ready" && !messages.length && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No messages yet</EmptyTitle>
                <EmptyDescription>When {other.name} and {mine.name} write to each other here, both sides show up in this pane.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {messages.length > 0 && (hasMore ? (
            <Button variant="outline" size="sm" className="self-center" disabled={status === "loading"} onClick={onLoadMore}>
              {status === "loading" ? "Loading earlier messages" : "Load earlier messages"}
            </Button>
          ) : (
            <p className="text-center text-xs text-muted-foreground">Start of the conversation</p>
          ))}
          {messages.length > 0 && (
            <ol aria-label="Messages" className="flex flex-col gap-5">
              {messages.map((m, n) => {
                const speaker = agent(m.from)
                const right = m.from === mine.id
                const name = speaker?.name ?? m.from
                const parent = m.replyTo ? byId.get(m.replyTo) : undefined
                const quoted = parent && messages[n - 1]?.id !== parent.id
                return (
                  <li key={m.id} data-slot="conversation-message" data-side={right ? "mine" : "theirs"} data-state={m.state}>
                    <Message align={right ? "end" : "start"}>
                      <Face agent={speaker} id={m.from} className="mt-0.5 self-start" />
                      <MessageContent className="gap-1">
                        <MessageHeader className={cn("gap-1.5 px-0", right && "justify-end")}>
                          <span className="text-foreground">{name}</span>
                          <Time at={m.at} className="font-normal" />
                        </MessageHeader>
                        {quoted && (
                          <p className={cn("flex max-w-[85%] items-center gap-1 text-xs text-muted-foreground", right && "self-end")}>
                            <CornerDownRightIcon className="size-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">Reply to {agent(parent.from)?.name ?? parent.from}: {parent.text}</span>
                          </p>
                        )}
                        <Bubble align={right ? "end" : "start"} variant={right ? "muted" : "outline"} className="max-w-[85%]">
                          <BubbleContent className={cn("whitespace-pre-wrap", m.state === "failed" && "border-destructive/40")}><Body message={m} onNavigate={onNavigate} /></BubbleContent>
                        </Bubble>
                        <Note message={m} to={(right ? other : mine).name} />
                      </MessageContent>
                    </Message>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      </div>
    </section>
  )
}
