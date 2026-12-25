import { useQueryClient } from "@tanstack/react-query"
import { BellIcon, RotateCcwIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate, useParams } from "react-router"
import { Streamdown } from "streamdown"

import { Attachments } from "@/app/attachments"
import { Composer, type Message as Sent } from "@/app/composer"
import { recent, threadPath, useLimits, usePlans, useProjects, useThread } from "@/app/data"
import { PageHeader } from "@/app/page-header"
import { ThreadFind } from "@/app/thread-find"
import { markFor, merge, send, threadKey, update, useThreadState, type SentTurn } from "@/app/thread-store"
import { ChangesButton, ThreadPanel } from "@/app/thread-panel"
import { Work } from "@/app/work"
import { clearHits, markHits, matches, replyMarkdown, type Hit } from "@/lib/find"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Skeleton } from "@/components/ui/skeleton"
import { gyoza, isLive, type Tool } from "@/lib/gyoza"
import { split } from "@/lib/steps"

/** What a turn was started by: a person's words, or the harness itself. */
function Request({ text, files = [] }: { text: string; files?: string[] }) {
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
        <Attachments files={files} className="justify-end" />
        <Bubble variant="secondary" align="end">
          <BubbleContent className="whitespace-pre-wrap">{text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

/** Puts the folder's files back to how they were before a message was sent. */
function Rewind({ folder, id }: { folder: string; id: string }) {
  const [result, setResult] = useState("")
  if (result) return <p className="self-end text-xs text-muted-foreground">{result}</p>
  const rewind = () =>
    gyoza.rewind(folder, id).then(
      (r) => setResult(`Rewound: ${r.restored} ${r.restored === 1 ? "file" : "files"} restored, ${r.removed} removed`),
      (x) => setResult(String(x).replace(/^Error: /, "")),
    )
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="ghost" size="xs" className="-mt-2 self-end text-muted-foreground" />}>
        <RotateCcwIcon /> Rewind to here
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Undo every file change since this message?</AlertDialogTitle>
          <AlertDialogDescription>Changed files are put back and files made since are removed. The conversation stays.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={rewind}>Rewind</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function CopyReply({ text }: { text: string }) {
  const [note, setNote] = useState("")
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setNote("Copied")
      setTimeout(() => setNote(""), 1200)
    } catch { setNote("Could not copy") }
  }
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground" data-copy-reply="">
      <Button type="button" variant="ghost" size="xs" onClick={() => void copy()}>Copy</Button>
      {note && <span>{note}</span>}
    </p>
  )
}

function TurnView({ turn, running, rewind, hit }: { turn: SentTurn; running?: boolean; rewind?: { folder: string; id: string }; hit?: Hit }) {
  const { work, reply } = split(turn.steps)
  const reveal = !!hit && (hit.where === "work" || hit.where === "tool")
  return (
    <div className="flex flex-col gap-4">
      {turn.request && <Request text={turn.request} files={turn.files} />}
      {rewind && <Rewind key={rewind.id} folder={rewind.folder} id={rewind.id} />}
      {turn.notes?.map((note, n) => <Marker key={n}><MarkerContent>{note}</MarkerContent></Marker>)}
      <Work steps={work} running={running} ms={turn.ms} reveal={reveal} revealStep={hit?.step} />
      {reply && <Streamdown className="text-[15px] leading-relaxed" isAnimating={running}>{reply}</Streamdown>}
      {reply && !running && <CopyReply text={replyMarkdown(turn) || reply} />}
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
  const key = threadKey(id)
  const state = useThreadState(key)
  const thread = useThread(saved)
  const projects = useProjects()
  const queries = useQueryClient()
  const navigate = useNavigate()
  const plans = usePlans()
  const limits = useLimits()
  const began = useRef(false)
  const [panel, setPanel] = useState(panelWasOpen)
  const [find, setFind] = useState(false)
  const [query, setQuery] = useState("")
  const [at, setAt] = useState(0)
  const [saveNote, setSaveNote] = useState("")
  const board = useRef<HTMLDivElement>(null)

  const chat = recent(projects.data).find((c) => c.id === saved)
  const folder = state.folder || start?.folder || chat?.cwd || thread.data?.turns[0]?.cwd || ""
  const tool: Tool | undefined = state.tool ?? start?.tool ?? thread.data?.tool ?? chat?.tool

  const submit = (m: Sent) => {
    if (saved && !state.session) update(key, { session: key }) // a saved thread is resumed, not started again
    void send(key, m, folder, queries)
  }

  useEffect(() => {
    if (!start || began.current) return
    began.current = true
    history.replaceState({ ...history.state, usr: null }, "") // a reload must not send it twice
    const { folder: where, ...message } = start
    update(key, { settings: message })
    void send(key, message, where, queries)
  })

  // Once a new thread is saved, its address becomes the saved chat's.
  useEffect(() => {
    if (!saved && state.chat && !state.run) navigate(threadPath({ id: state.chat }), { replace: true })
  }, [saved, state.chat, state.run, navigate])

  const running = !!state.run
  const busy = running || (!state.turns.length && !!thread.data && isLive(thread.data)) // running here, or in another window
  const turns = merge(thread.data?.turns ?? [], state)
  const hits = find ? matches(turns, query) : []
  const hit = hits[at]
  const closeFind = () => { setFind(false); setQuery(""); setAt(0); if (board.current) clearHits(board.current) }
  const stepFind = (dir: number) => { if (hits.length) setAt((n) => (n + dir + hits.length) % hits.length) }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "f") { e.preventDefault(); setFind(true) }
      if (e.key === "Escape" && find) { e.preventDefault(); closeFind() }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  useEffect(() => {
    const root = board.current
    if (!root) return
    clearHits(root)
    if (!find || !query.trim() || !hit) return
    const turnEl = root.querySelector(`[data-turn="${hit.turn}"]`) as HTMLElement | null
    turnEl?.scrollIntoView({ block: "center" })
    const paint = () => {
      clearHits(root)
      const marks = markHits(root, query)
      const before = hits.slice(0, at).filter((h) => h.turn === hit.turn).length
      const inTurn = [...(turnEl?.querySelectorAll("mark.hit") ?? [])] as HTMLElement[]
      const on = inTurn[before] || inTurn[0] || marks[0]
      marks.forEach((m) => m.classList.remove("on"))
      if (on) { on.classList.add("on"); on.scrollIntoView({ block: "center" }) }
    }
    const t = window.setTimeout(paint, 40)
    return () => window.clearTimeout(t)
  }, [find, query, at, hit?.turn, hit?.step, hit?.where, turns.length])

  const save = async () => {
    if (!saved) return
    setSaveNote("")
    try {
      const { markdown, name } = await gyoza.markdown(saved)
      const a = document.createElement("a")
      a.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }))
      a.download = name
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
      setSaveNote("Saved")
      setTimeout(() => setSaveNote(""), 1200)
    } catch { setSaveNote("Could not save") }
  }
  const { limit, plan } = state
  const other = limit && plans.data?.find((p) => p.signed_in && p.tool !== limit.tool && !limits.data?.[p.tool])

  // A thread cannot change its agent, so the message and anything queued start a new one.
  const moveTo = (to: Tool) => {
    const next = `new:${crypto.randomUUID()}`
    const moved = [limit!.message, ...state.queue].map((m) => ({ ...m, tool: to, model: "", effort: "", own: false }))
    update(key, { queue: [], limit: undefined })
    update(next, { settings: { tool: to, access: moved[0].access } })
    moved.forEach((m) => void send(next, m, folder, queries))
    navigate(threadPath({ id: next }))
  }

  const toggle = () => setPanel((panelWasOpen = !panel))
  // What the panel sends is an ordinary reply, allowed to edit because it asks for a change.
  const ask = (text: string) => submit({
    text, tool: tool ?? "claude", model: state.settings.model ?? "", effort: state.settings.effort ?? "", access: "edit", browser: false, own: false, without: [], files: [],
  })
  return (
    <ResizablePanelGroup className="min-h-0">
      <ResizablePanel id="thread" minSize={360}>
        <div className="flex h-full flex-col">
          <div className="flex items-center pr-3">
            <div className="min-w-0 flex-1">
              <PageHeader folder={folder} title={chat?.title || thread.data?.turns[0]?.request || state.turns[0]?.request || start?.text || "Thread"} />
            </div>
            {find && <ThreadFind query={query} hits={hits} at={Math.min(at, Math.max(hits.length - 1, 0))} onQuery={(q) => { setQuery(q); setAt(0) }} onStep={stepFind} onClose={closeFind} />}
            {saved && <Button variant="ghost" size="sm" onClick={() => void save()}>Save</Button>}
            {saveNote && <span className="text-xs text-muted-foreground">{saveNote}</span>}
            {folder && <ChangesButton folder={folder} busy={busy} open={panel} onClick={toggle} />}
          </div>
          <MessageScrollerProvider defaultScrollPosition="end" autoScroll>
            <MessageScroller className="flex-1">
              <MessageScrollerViewport className="px-6">
                <div ref={board}>
                <MessageScrollerContent className="mx-auto w-full max-w-2xl gap-8 pt-4 pb-10">
                  {saved && thread.isPending && !state.turns.length && <div className="flex flex-col gap-3"><Skeleton className="h-10 w-2/3 self-end rounded-2xl" /><Skeleton className="h-4 w-48" /><Skeleton className="h-20" /></div>}
                  {turns.map((t, n) => (
                    <MessageScrollerItem key={`${t.time}-${n}`} messageId={`${n}`} data-turn={n}>
                      <div data-turn={n}>
                        <TurnView turn={t} running={busy && n === turns.length - 1} rewind={running ? undefined : markFor(t, state.marks)} hit={hit?.turn === n ? hit : undefined} />
                      </div>
                    </MessageScrollerItem>
                  ))}
                  {(state.error || thread.error) && <Marker className="text-destructive"><MarkerContent>{state.error || String(thread.error)}</MarkerContent></Marker>}
                  {limit && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
                      <span className="text-wait">{limit.text.replace(": limit reached", " has reached its limit")}</span>
                      {other && <Button size="sm" onClick={() => moveTo(other.tool)}>Try with {other.name} in a new thread</Button>}
                    </div>
                  )}
                  {plan && !running && (
                    <Button size="sm" className="self-start" onClick={() => {
                      update(key, { plan: undefined, settings: { ...state.settings, access: "edit" } })
                      submit({ ...plan, access: "edit", files: [], text: "Go ahead and carry out the plan." })
                    }}>Run this plan</Button>
                  )}
                </MessageScrollerContent>
                </div>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
          <div className="mx-auto w-full max-w-[45rem] px-6 pb-5">
            <Composer placeholder={running ? "Write the next message" : "Reply"} thread={key} tool={tool} folder={folder} onSend={submit} />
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
