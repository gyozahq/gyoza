import { useQueryClient } from "@tanstack/react-query"
import { BellIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useLocation, useParams } from "react-router"
import { Streamdown } from "streamdown"

import { Composer, type Message as Sent } from "@/app/composer"
import { recent, useProjects, useThread } from "@/app/data"
import { PageHeader } from "@/app/page-header"
import { ChangesButton, ThreadPanel } from "@/app/thread-panel"
import { Work } from "@/app/work"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Skeleton } from "@/components/ui/skeleton"
import { gyoza, isLive, type Step, type Tool, type Turn } from "@/lib/gyoza"
import { split } from "@/lib/steps"

/** What a turn was started by: a person's words, or the harness itself. */
function Request({ text }: { text: string }) {
  if (/^<(task-notification|system-reminder|command-)/.test(text.trim())) {
    return (
      <Marker>
        <MarkerIcon><BellIcon /></MarkerIcon>
        <MarkerContent>{text.match(/<summary>([^<]*)/)?.[1] ?? "Background work finished"}</MarkerContent>
      </Marker>
    )
  }
  return (
    <Message align="end">
      <MessageContent>
        <Bubble variant="secondary" align="end">
          <BubbleContent className="whitespace-pre-wrap">{text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

function TurnView({ turn, running }: { turn: Turn; running?: boolean }) {
  const { work, reply } = split(turn.steps)
  return (
    <div className="flex flex-col gap-4">
      {turn.request && <Request text={turn.request} />}
      <Work steps={work} running={running} ms={turn.ms} />
      {reply && <Streamdown className="text-[15px] leading-relaxed" isAnimating={running}>{reply}</Streamdown>}
    </div>
  )
}

export function ThreadPage() {
  const id = decodeURIComponent(useParams().id!)
  return <ThreadView key={id} id={id} />
}

type Start = Sent & { folder: string }

let panelWasOpen = false // stays as the person left it from thread to thread

function ThreadView({ id }: { id: string }) {
  const [start] = useState(useLocation().state as Start | null)
  const saved = id.startsWith("new:") ? "" : id
  const thread = useThread(saved)
  const projects = useProjects()
  const queries = useQueryClient()
  const [live, setLive] = useState<Turn[]>([])
  const [error, setError] = useState("")
  const [run, setRun] = useState("")
  const session = useRef(saved)
  const began = useRef(false)
  const [panel, setPanel] = useState(panelWasOpen)

  const chat = recent(projects.data).find((c) => c.id === saved)
  const folder = start?.folder ?? chat?.cwd ?? thread.data?.turns[0]?.cwd ?? ""
  const tool: Tool | undefined = start?.tool ?? thread.data?.tool ?? chat?.tool

  const send = async (m: Sent) => {
    const key = crypto.randomUUID()
    const from = Date.now()
    const update = (change: (t: Turn) => Turn) => setLive((all) => [...all.slice(0, -1), change(all[all.length - 1])])
    setRun(key)
    setError("")
    setLive((all) => [...all, { time: new Date().toISOString(), request: m.text, cwd: folder, steps: [] }])
    try {
      await gyoza.send({ run: key, tool: m.tool, folder, text: m.text, resume: session.current || undefined, model: m.model, access: m.access }, (e) => {
        if (e.t === "text" || e.t === "think" || e.t === "tool") update((t) => ({ ...t, steps: [...t.steps, e as Step] }))
        else if (e.t === "error" || (e as { t: string }).t === "limit") setError((e as { text: string }).text)
        else if (e.t === "done" && e.chat) session.current = e.chat
      })
    } catch (problem) {
      setError(String(problem))
    }
    update((t) => ({ ...t, ms: Date.now() - from }))
    setRun("")
    queries.invalidateQueries({ queryKey: ["projects"] })
  }

  useEffect(() => {
    if (!start || began.current) return
    began.current = true
    history.replaceState({ ...history.state, usr: null }, "") // a reload must not send it twice
    void send(start)
  })

  const busy = !!run || (!live.length && !!thread.data && isLive(thread.data)) // running here, or in another window
  const turns = [...(thread.data?.turns ?? []), ...live]
  const toggle = () => setPanel((panelWasOpen = !panel))
  // What the panel sends is an ordinary reply, allowed to edit because it asks for a change.
  const ask = (text: string) => void send({ text, tool: tool ?? "claude", model: start?.model ?? "", access: "edit" })
  return (
    <ResizablePanelGroup className="min-h-0">
      <ResizablePanel id="thread" minSize={360}>
        <div className="flex h-full flex-col">
          <div className="flex items-center pr-3">
            <div className="min-w-0 flex-1">
              <PageHeader folder={folder} title={chat?.title || start?.text || thread.data?.turns[0]?.request || "Thread"} />
            </div>
            {folder && <ChangesButton folder={folder} busy={busy} open={panel} onClick={toggle} />}
          </div>
          <MessageScrollerProvider defaultScrollPosition="end" autoScroll>
            <MessageScroller className="flex-1">
              <MessageScrollerViewport className="px-6">
                <MessageScrollerContent className="mx-auto w-full max-w-2xl gap-8 pt-4 pb-10">
                  {saved && thread.isPending && <div className="flex flex-col gap-3"><Skeleton className="h-10 w-2/3 self-end rounded-2xl" /><Skeleton className="h-4 w-48" /><Skeleton className="h-20" /></div>}
                  {turns.map((t, n) => (
                    <MessageScrollerItem key={`${t.time}-${n}`} messageId={`${n}`}>
                      <TurnView turn={t} running={busy && n === turns.length - 1} />
                    </MessageScrollerItem>
                  ))}
                  {(error || thread.error) && <Marker className="text-destructive"><MarkerContent>{error || String(thread.error)}</MarkerContent></Marker>}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
          <div className="mx-auto w-full max-w-[45rem] px-6 pb-5">
            <Composer placeholder="Reply" tool={tool} initial={start ?? undefined} running={!!run} onSend={send} onStop={() => gyoza.stop(run)} />
          </div>
        </div>
      </ResizablePanel>
      {panel && folder && (
        <>
          <ResizableHandle />
          <ResizablePanel id="changes" defaultSize="42%" minSize={320}>
            <ThreadPanel folder={folder} busy={busy} onAsk={ask} />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}
