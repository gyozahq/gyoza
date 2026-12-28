import { Prompts } from "@/app/prompts"
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useLocation } from "react-router"
import { Streamdown } from "streamdown"

import { Composer, type Message as Sent } from "@/app/composer"
import { useAgents, usePickTool, useThread } from "@/app/data"
import { Mark } from "@/app/marks"
import { Work } from "@/app/project-work"
import { ThreadTotal } from "@/app/thread-parts"
import { Request } from "@/app/thread-page"
import { merge, send, update, useThreadState, type SentTurn } from "@/app/thread-store"
import { replyLinks } from "@/app/reply-links"
import { Button } from "@/components/ui/button"
import { Marker, MarkerContent } from "@/components/ui/marker"
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { describe, split } from "@/lib/steps"

function Answer({ turn, running }: { turn: SentTurn; running: boolean }) {
  const { work, reply } = split(turn.steps)
  const now = work.findLast((s) => s.t === "tool")
  return (
    <div className="flex flex-col gap-4">
      {turn.request && <Request text={turn.request} files={turn.files} />}
      {turn.notes?.map((note, i) => <p key={i} className="text-sm text-muted-foreground">{note}</p>)}
      {reply && <Streamdown components={replyLinks} className="text-[0.9375rem] leading-relaxed" isAnimating={running}>{reply}</Streamdown>}
      {running && !reply && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Mark className="w-5 origin-bottom animate-breathe text-live motion-reduce:animate-none" />
          {!now ? "Thinking" : /gyoza-app/.test(`${now.t === "tool" && (now.name + String(now.input.server ?? ""))}`) ? "Working on it" : describe(now).title}
        </p>
      )}
    </div>
  )
}

/** The one ongoing chat with a project's lead, which the person knows as Gyoza. */
export function ProjectChat({ folder, name }: { folder: string; name: string }) {
  const key = `new:lead:${folder}`
  const state = useThreadState(key)
  const agents = useAgents()
  const lead = agents.data?.find((a) => a.project === folder && a.lead)
  const thread = useThread(lead?.chat ?? "")
  const queries = useQueryClient()
  const pick = usePickTool()
  const location = useLocation()
  const handed = (location.state as { say?: Sent } | null)?.say
  const began = useRef<Sent | undefined>(undefined)

  // A conversation stays with the agent it started with.
  const submit = (m: Sent) => {
    const session = state.session || lead?.session || ""
    const tool = (session && (state.tool ?? lead?.tool)) || pick()
    update(key, { lead: true, session })
    void send(key, { ...m, tool, model: "", effort: "", own: false, without: [], browser: "" }, folder, queries)
  }

  // A message handed over from Home is sent once, after the chat it joins is known.
  useEffect(() => {
    if (!handed || agents.isPending || began.current === handed) return
    began.current = handed
    history.replaceState({ ...history.state, usr: null }, "") // a reload must not send it twice
    submit(handed)
  })

  const running = !!state.run
  const turns = merge(thread.data?.turns ?? [], state)
  const lastTokens = turns.at(-1)?.tokens
  const context = lastTokens?.context && lastTokens?.window ? { used: lastTokens.context, window: lastTokens.window } : undefined
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageScrollerProvider defaultScrollPosition="end" autoScroll>
        <MessageScroller className="flex-1">
          <MessageScrollerViewport className="px-6">
            <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-8 pt-8 pb-10">
              {!turns.length && (
                <div className="flex flex-col gap-2 pt-[12vh] text-center">
                  <h1 className="text-3xl font-semibold tracking-tight">What should we do in {name}?</h1>
                  <p className="text-sm text-muted-foreground">Say a goal, a bug, an idea or a question. You see the plan before any work starts.</p>
                </div>
              )}
              {turns.map((t, n) => (
                <MessageScrollerItem key={`${t.time}-${n}`} messageId={`${n}`}>
                  <Answer turn={t} running={running && n === turns.length - 1} />
                </MessageScrollerItem>
              ))}
              <Prompts thread={key} />
              {(state.error || thread.error) && <Marker className="text-destructive"><MarkerContent>{state.error || String(thread.error)}</MarkerContent></Marker>}
              {state.limit && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
                  <span className="text-wait">{state.limit.text.replace(": limit reached", " has reached its limit")}</span>
                  <Button size="sm" onClick={() => {
                    const message = state.limit!.message
                    update(key, { session: "", tool: undefined, limit: undefined })
                    void send(key, { ...message, tool: pick(message.tool) }, folder, queries)
                  }}>Go on with your other plan</Button>
                </div>
              )}
              {lead?.chat && !!turns.length && <ThreadTotal chat={lead.chat} />}
              <Work folder={folder} />
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <div className="mx-auto w-full max-w-[51rem] px-6 pb-5">
        <Composer words placeholder={running ? "Write the next message" : "Ask, or say what you want done"} thread={key} folder={folder} context={context} onSend={submit} />
      </div>
    </div>
  )
}
