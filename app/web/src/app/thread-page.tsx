import { Prompts, TicketPrompts } from "@/app/prompts"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeftIcon, ArrowRightIcon, ArrowRightLeftIcon, BellIcon, DownloadIcon, GitForkIcon, RotateCcwIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { ChatAccess } from "@/app/access"
import { lookAt } from "@/app/attention"
import { called } from "@/app/ask-store"
import { Attachments } from "@/app/attachments"
import { Composer, type Message as Sent } from "@/app/composer"
import { projectName, projectPath, recent, threadPath, useForkThread, useNewThread, useLimits, usePlans, useProjects, useThread } from "@/app/data"
import { usePaneFocus } from "@/app/pane-focus"
import { useShortcut } from "@/app/shortcuts"
import { ProjectPicker } from "@/app/project-picker"
import { StartedThread } from "@/app/project-work"
import { usePointedAt } from "@/app/pointed-at"
import { SwitchAccount } from "@/app/settings/accounts"
import { TOOLS } from "@/app/settings/tools"
import { HandoffDialog } from "@/app/thread-handoff"
import { keepHandoff } from "@/lib/handoff"
import { ThreadFind } from "@/app/thread-find"
import { ThreadMoveButton, ThreadMoveReceipt, ThreadMoveStatus, useThreadMoves } from "@/app/thread-move"
import { ThreadTotal } from "@/app/thread-parts"
import { accessFor, markFor, merge, readBrowser, send, sessionOf, stop, threadKey, update, useThreadState, type SentTurn } from "@/app/thread-store"
import { Stage } from "@/app/thread-stage"
import { Story } from "@/app/thread-story"
import { ChangesButton } from "@/app/thread-panel"
import { clearHits, markHits, matches, replyMarkdown, type Hit } from "@/lib/find"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { AgentConversation } from "@/components/agent-conversation"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { chatTitle, gyoza, isCopy, isLive, type Chat, type Thread, type Tool } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

/** What a turn was started by: a person's words, or the harness itself. */
export function Request({ text, files = [] }: { text: string; files?: string[] }) {
  if (/^<(task-notification|system-reminder)/.test(text.trim())) {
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

/** What was asked, under the title. Long requests fold. */
function Ask({ text, files = [] }: { text: string; files?: string[] }) {
  const [all, setAll] = useState(false)
  return (
    <div className="flex flex-col gap-3">
      <Attachments files={files} />
      {text && <button type="button" onClick={() => setAll(!all)} className={cn("max-w-prose text-left text-base leading-relaxed whitespace-pre-wrap text-muted-foreground select-text", !all && "line-clamp-3")}>{all ? text : text.replace(/\s+/g, " ")}</button>}
    </div>
  )
}

function EditMessage({ turn, restore, resend }: { turn: SentTurn; restore?: { folder: string; id: string }; resend: (text: string) => void }) {
  const [editing, edit] = useState(false)
  const [text, change] = useState(turn.request)
  const [files, reset] = useState(false)
  const [error, fail] = useState("")
  const [busy, wait] = useState(false)
  if (!editing) return <Button variant="ghost" size="xs" className="self-end text-muted-foreground" onClick={() => edit(true)}>Edit and resend</Button>
  return <fieldset disabled={busy} className="flex flex-col gap-2 text-sm">
    <Textarea aria-label="Edited message" className="min-h-24" value={text} onChange={e => change(e.target.value)} />
    {restore && <label><input type="checkbox" checked={files} onChange={e => reset(e.target.checked)} /> Restore files and remove files created since this message</label>}
    <div className="flex justify-end gap-2">
      <Button variant="outline" onClick={() => edit(false)}>Cancel</Button>
      <Button disabled={!text.trim()} onClick={async () => {
        wait(true)
        try {
          if (files && restore) await gyoza.rewind(restore.folder, restore.id)
          resend(text.trim())
          edit(false)
        } catch (e) { fail(String(e)) }
        finally { wait(false) }
      }}>Send in new thread</Button>
    </div>
    {error && <p className="text-destructive">{error}</p>}
  </fieldset>
}

/** After a handoff fails to start: the first attempt may still have reached the agent, and nothing here can
 * prove otherwise. The person's edited message is kept on this computer, nothing is retried on its own, and
 * a separate copy is sent only after they confirm the duplicate risk. */
function HandoffRecovery({ message, folder }: { message: Sent; folder: string }) {
  const startNew = useNewThread()
  const [text, edit] = useState(message.text)
  const [earlier, setEarlier] = useState<string | null>(null)
  const [checking, check] = useState(false)
  const [sure, confirm] = useState(false)
  const [sent, send] = useState(false)
  const again = async () => {
    check(true)
    try { setEarlier((await gyoza.thread(message.handover!)).handedTo ?? "") }
    catch { setEarlier("") }
    finally { check(false) }
  }
  const change = (value: string) => { edit(value); keepHandoff(message.handover!, message.tool, value) }
  return <div className="flex flex-col gap-2 text-sm" role="group" aria-label="Handoff did not start">
    <p className="text-muted-foreground">Nothing is sent again unless you choose to. Your message is kept on this computer and comes back in Hand off.</p>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={checking} onClick={() => void again()}>{checking ? "Checking…" : "Check again"}</Button>
      {earlier && <Button size="sm" variant="outline" nativeButton={false} render={<Link to={threadPath({ id: earlier })} />}>Open previously linked thread</Button>}
      {earlier !== null && <span className="text-muted-foreground">{earlier ? "A thread was linked from this one earlier. It may not be this attempt." : "No linked thread found. This attempt may still have reached the agent."}</span>}
    </div>
    <Textarea aria-label="Handoff message" className="max-h-60 min-h-24 font-mono text-xs" value={text} onChange={e => change(e.target.value)} />
    <label className="flex items-start gap-2 text-muted-foreground">
      <input type="checkbox" className="mt-1" checked={sure} onChange={e => confirm(e.target.checked)} />
      <span>I understand the first attempt may already have reached the agent, so this makes a separate copy.</span>
    </label>
    <Button size="sm" variant="outline" className="self-end" disabled={sent || !sure || !text.trim()}
      onClick={() => { send(true); keepHandoff(message.handover!, message.tool, text.trim()); startNew(folder, { ...message, text: text.trim() }) }}>Send a separate copy</Button>
  </div>
}

/** The threads a chat started in one turn, read from what its tool answered. */
const startedIn = (turn: SentTurn) => turn.steps.flatMap((s) =>
  s.t === "tool" && called(s)?.tool === "start_thread" ? s.out?.match(/Thread ([A-Z0-9]+-\d+):/)?.[1] ?? [] : [])

function TurnView({ turn, resend, first, title, newest, running, rewind, folder, tool, onFile, onOpen, hit }: {
  resend?: (text: string) => void; turn: SentTurn; first: boolean; title: string; newest: boolean; running?: boolean; rewind?: { folder: string; id: string }; folder: string; tool?: Tool
  onFile: (path: string) => void; onOpen: (step: number) => void; hit?: Hit
}) {
  const reply = replyMarkdown(turn)
  const [line, ...rest] = turn.request.trim().split("\n")
  const same = chatTitle(line) === title // the title already says it
  return (
    <div className="flex flex-col gap-5">
      {first ? (
        <header className="mb-2 flex flex-col gap-3">
          <h1 className="line-clamp-3 text-4xl leading-[1.12] font-semibold tracking-[-0.03em] text-balance">{title.replace(/^[A-Z]+-\d+: /, "")}</h1>
          <Ask text={same && title.length < 110 ? rest.join("\n").trim() : turn.request.trim()} files={turn.files} />
        </header>
      ) : turn.request && <Request text={turn.request} files={turn.files} />}
      {resend && <EditMessage turn={turn} restore={rewind} resend={resend} />}
      {rewind && <Rewind key={rewind.id} folder={rewind.folder} id={rewind.id} />}
      {turn.notes?.map((note, n) => <Marker key={n}><MarkerContent>{note}</MarkerContent></Marker>)}
      <Story turn={turn} tool={tool} newest={newest} running={running} folder={folder} hit={hit} onFile={onFile} onOpen={onOpen}>
        {reply && !running && <div className="mt-3 -ml-2"><CopyReply text={reply} /></div>}
      </Story>
      {startedIn(turn).map((id) => <StartedThread key={id} id={id} />)}
    </div>
  )
}

export type Start = (Sent & { folder: string }) | { folder: string; forkFrom: string; tool?: Tool }

export function ThreadView({ id, start, top, openPath, openConversation, panel, review, savedAs, fallback }: {
  id: string
  start?: Start
  top: React.ReactNode
  openPath: (path: string) => void
  openConversation: (root: string) => void
  panel: boolean
  review: (toggle: boolean) => void
  savedAs: (path: string) => void
  fallback: string
}) {
  const active = usePaneFocus()
  const saved = id.startsWith("new:") ? "" : id
  const key = threadKey(id)
  const state = useThreadState(key)
  const source = saved || state.forkFrom || (start && "forkFrom" in start ? start.forkFrom : "")
  const thread = useThread(source)
  const teamMessages = useQuery({
    queryKey: ["team-messages", "thread", saved], queryFn: () => gyoza.teamMessages({ thread: saved }),
    enabled: !!saved, refetchInterval: saved ? 5_000 : false,
  }).data ?? []
  const linkedMessages = teamMessages
  const projects = useProjects()
  const queries = useQueryClient()
  const navigate = useNavigate()
  const startNew = useNewThread()
  const plans = usePlans()
  const limits = useLimits()
  const began = useRef(false)
  const [find, setFind] = useState(false)
  const [query, setQuery] = useState("")
  const [at, setAt] = useState(0)
  const [saveNote, setSaveNote] = useState("")
  const [stage, setStage] = useState<{ turn: number; step: number } | null>(null)
  const [handoff, setHandoff] = useState(false)
  const board = useRef<HTMLDivElement>(null)

  const chat = recent(projects.data).find((c) => c.id === saved)
  const folder = state.folder || start?.folder || chat?.cwd || thread.data?.turns[0]?.cwd || fallback
  const tool: Tool | undefined = state.tool ?? start?.tool ?? thread.data?.tool ?? chat?.tool
  const moves = useThreadMoves(saved, tool)

  const submit = (m: Sent) => {
    if (moves.active) return
    if (saved && !state.session) update(key, { session: key }) // a saved thread is resumed, not started again
    if (!saved && state.forkFrom && !state.session) update(key, { session: sessionOf(state.forkFrom) })
    void send(key, m, folder, queries)
  }

  useEffect(() => {
    if (!start || saved || began.current || state.turns.length) return
    began.current = true
    history.replaceState({ ...history.state, usr: null }, "") // a reload must not send it twice
    if ("forkFrom" in start) {
      update(key, { forkFrom: start.forkFrom, folder: start.folder, tool: start.tool, session: sessionOf(start.forkFrom) })
      return
    }
    const { folder: where, ...message } = start
    update(key, { settings: message })
    void send(key, message, where, queries)
  })

  // Once a new thread is saved, its address becomes the saved chat's.
  useEffect(() => {
    if (!saved && state.chat && !state.run) savedAs(threadPath({ id: state.chat }))
  }, [saved, state.chat, state.run, savedAs])

  const running = !!state.run
  const busy = running || (!!saved && !state.turns.length && !!chat && isLive(chat)) // running here, or in another window
  useEffect(() => {
    if (active && saved) lookAt(saved, thread.data?.time ?? chat?.time ?? Date.now() / 1000)
  }, [active, saved, thread.data?.time, chat?.time])
  const historyTurns = thread.data?.turns ?? []
  const cut = !saved && state.through ? historyTurns.findIndex(t => t.through === state.through) : -1
  const turns = merge(!saved && state.through ? historyTurns.slice(0, Math.max(cut, 0)) : historyTurns, state)
  const resend = (turn: SentTurn, text: string) => {
    if (!tool || !saved) return
    const next = `new:${crypto.randomUUID()}`
    const message: Sent = {
      model: "", effort: "", browser: readBrowser(key), from: "", without: [],
      off: localStorage.getItem(`off:${key}`)?.split(",").filter(Boolean) ?? [], ...state.settings,
      tool, access: accessFor(tool, state.settings.access),
      text, files: turn.files ?? [], own: false,
    }
    update(next, { settings: message, tool, folder, through: turn.through, forkFrom: turn.through ? saved : "", session: turn.through ? key : "" })
    void send(next, message, folder, queries)
    navigate(threadPath({ id: next }))
  }
  const hits = find ? matches(turns, query) : []
  const hit = hits[at]
  const closeFind = () => { setFind(false); setQuery(""); setAt(0) }
  const stepFind = (dir: number) => { if (hits.length) setAt((n) => (n + dir + hits.length) % hits.length) }

  useShortcut("find", () => { if (active) setFind(true) })

  const hitTurn = hit?.turn ?? -1
  const hitStep = hit?.step ?? -1
  const hitWhere = hit?.where ?? ""
  const hitsBefore = hit ? hits.slice(0, at).filter((h) => h.turn === hit.turn).length : 0
  useEffect(() => {
    const root = board.current
    if (!active) return
    clearHits()
    if (!root) return
    if (!find || !query.trim() || hitTurn < 0) return
    const turnEl = root.querySelector(`[data-turn="${hitTurn}"]`) as HTMLElement | null
    turnEl?.scrollIntoView({ block: "center" })
    // Waits a moment, so a folded step that holds the match has opened.
    const paint = () => markHits(root, query, turnEl, hitsBefore)?.scrollIntoView({ block: "center" })
    const t = window.setTimeout(paint, 40)
    return () => { window.clearTimeout(t); clearHits() }
  }, [active, find, query, hitTurn, hitStep, hitWhere, hitsBefore, turns.length])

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
      setSaveNote("Downloaded")
      setTimeout(() => setSaveNote(""), 1200)
    } catch { setSaveNote("Could not export") }
  }
  const pointed = usePointedAt(saved ? threadPath({ id: saved }) : "", useLocation(), board, turns)
  // A saved thread opens at the top of its newest answer.
  const placed = useRef(false)
  useEffect(() => {
    if (placed.current || !turns.length) return
    placed.current = true
    if (busy || pointed) return
    const t = window.setTimeout(() => board.current?.querySelector(`[data-turn="${turns.length - 1}"]`)?.scrollIntoView({ block: "start" }), 60)
    return () => window.clearTimeout(t)
  }, [turns.length, busy, pointed])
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

  // Holds the message, and anything queued after it, until the plan resets; the engine sends it then.
  const [held, setHeld] = useState("")
  const holdForReset = async () => {
    const m = limit!.message
    const text = [m, ...state.queue].map((x) => x.text).join("\n\n")
    const resume = state.session || (saved && !saved.startsWith("new:") ? sessionOf(saved) : "")
    try {
      const item = await gyoza.sendAtReset("chat", { tool: limit!.tool, folder, text, resume, model: m.model, effort: m.effort, access: m.access, attach: m.files })
      update(key, { queue: [], limit: undefined })
      setHeld(item.resets ? `Sends on its own when ${TOOLS[limit!.tool]} resets at ${new Date(item.resets * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : `Sends on its own once ${TOOLS[limit!.tool]} works again.`)
      void queries.invalidateQueries({ queryKey: ["later"] })
    } catch (e) { setHeld(`Could not hold it: ${String(e).replace(/^Error: /, "")}`) }
  }

  const toggle = () => review(true)
  // Until the second message a chat can move: its first message starts again in the other project.
  const move = (to: string) => {
    const first = state.turns[0]
    stop(key)
    if (saved) void gyoza.markThread(saved, { archived: true }).then(() => queries.invalidateQueries({ queryKey: ["projects"] }))
    startNew(to, { ...(state.settings as Sent), text: first.request, files: first.files ?? [] })
  }
  const own = state.turns.length === 1 && turns.length === 1
    ? <ProjectPicker value={folder} onPick={move} />
    : <Button variant="ghost" size="sm" className="text-muted-foreground" nativeButton={false} render={<Link to={folder && projectName(folder) !== "No project" ? projectPath(folder) : "/threads"} />}>{projectName(folder)}</Button>
  const started = start && "text" in start ? start.text : ""
  const hint = state.settings.title || (start && "title" in start ? start.title : "")
  const title = chatTitle(chat?.title || hint || thread.data?.turns[0]?.request || state.turns[0]?.request || started || "Thread")
  const lastTokens = turns.at(-1)?.tokens
  const context = lastTokens?.context && lastTokens?.window ? { used: lastTokens.context, window: lastTokens.window } : undefined
  const composer = moves.active ? <ThreadMoveStatus thread={saved} move={moves.active} /> : (
    <Composer placeholder={running ? "Write the next message" : turns.length ? "Reply" : "Ask anything, or say what to do"} thread={key} tool={tool} folder={folder} chat={saved} revision={thread.data?.time} context={context} onSend={submit}
      onReview={() => { setStage(null); review(false) }} />
  )
  if (stage && turns[stage.turn] && !find && !state.prompts.length)
    return <>{top}<Stage key={`${stage.turn}-${stage.step}`} turn={turns[stage.turn]} title={title} start={stage.step} running={busy && stage.turn === turns.length - 1} folder={folder} onClose={() => setStage(null)} composer={composer} /></>
  return (
    <div className="@container/thread flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center pr-2 [&>header]:flex-1 max-md:flex-wrap max-md:pl-12 max-md:[&>header]:pl-0">
        {!isCopy(folder) && <span className="flex h-12 items-center pl-3 text-sm max-md:max-w-[60%] max-md:overflow-hidden max-md:pl-0">{own}</span>}
        {top}
        {!find && saved && chat && !isCopy(folder) && <ChatAccess chat={chat} />}
        {!find && saved && <Button variant="ghost" size="sm" className="md:@max-[340px]/thread:hidden" aria-label="Export as Markdown" title="Export as Markdown" onClick={() => void save()}><DownloadIcon /> <span className="@max-[640px]/thread:sr-only">Export</span></Button>}
        {!find && saveNote && <span className="text-xs text-muted-foreground">{saveNote}</span>}
        {!find && saved && chat && !!turns.length && tool && !moves.active && (
          <Button variant="ghost" size="sm" aria-label="Hand off" onClick={() => setHandoff(true)}><ArrowRightLeftIcon /> <span className="@max-[640px]/thread:sr-only">Hand off</span></Button>
        )}
        {!find && moves.enabled && !moves.active && !!turns.length && <ThreadMoveButton thread={saved} busy={busy || !!state.queue.length} />}
        {!find && saved && chat && !moves.active && <ForkButtons chat={chat} folder={folder} />}
        {!find && saved && chat && <HandoverLinks chat={chat} thread={thread.data} />}
        {!find && folder && <ChangesButton folder={folder} busy={busy} open={panel} onClick={toggle} />}
      </div>
      {handoff && saved && chat && tool && (
        <HandoffDialog open={handoff} onOpenChange={setHandoff} chat={saved} folder={folder} tool={tool} access={state.settings.access} />
      )}
      {find && <ThreadFind query={query} hits={hits} at={Math.min(at, Math.max(hits.length - 1, 0))} onQuery={(q) => { setQuery(q); setAt(0) }} onStep={stepFind} onClose={closeFind} />}
      <MessageScrollerProvider defaultScrollPosition="last-anchor" autoScroll>
        <MessageScroller className="flex-1">
          <MessageScrollerViewport className="px-6 [mask-image:linear-gradient(transparent,#000_1.5rem,#000_calc(100%-2.5rem),transparent)]">
            <div ref={board}>
            <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-12 pt-6 pb-10 max-md:pt-10">
              {source && thread.isPending && !state.turns.length && <div className="flex flex-col gap-3"><Skeleton className="h-10 w-2/3 self-end rounded-2xl" /><Skeleton className="h-4 w-48" /><Skeleton className="h-20" /></div>}
              {turns.flatMap((t, n) => [
                <MessageScrollerItem key={`${t.time}-${n}`} messageId={`${n}`} scrollAnchor data-turn={n} className="scroll-mt-8">
                  <TurnView turn={t} first={n === 0} title={title} newest={n === turns.length - 1} tool={tool} onOpen={(step) => setStage({ turn: n, step })} running={busy && n === turns.length - 1} resend={saved && !running && !moves.active && tool !== "grok" && t.request && (!n || t.through) ? text => resend(t, text) : undefined}
                    rewind={running || !!moves.active ? undefined : markFor(t, state.marks, saved, folder)} folder={folder} onFile={openPath} hit={hit?.turn === n ? hit : pointed?.turn === n ? pointed : undefined} />
                </MessageScrollerItem>,
                ...moves.results.filter(r => (n === 0 || Date.parse(t.time) <= r.returned_at * 1000) &&
                  (n === turns.length - 1 || r.returned_at * 1000 < Date.parse(turns[n + 1].time)))
                  .sort((a, b) => a.returned_at - b.returned_at).map(r =>
                    <MessageScrollerItem key={r.id} messageId={`host-${r.id}`} scrollAnchor><ThreadMoveReceipt result={r} /></MessageScrollerItem>),
              ])}
              {!!linkedMessages.length && (
                <div className="mt-6">
                  <AgentConversation messages={linkedMessages} title="Teammate messages" onOpen={openConversation} />
                </div>
              )}
              <Prompts thread={key} />
              {!running && folder && <TicketPrompts folder={folder} thread={key} />}
              {(state.error || thread.error) && <Marker className="text-destructive"><MarkerContent>{state.error || String(thread.error)}</MarkerContent></Marker>}
              {state.error && !running && (state.settings as Partial<Sent>).handover && (state.settings as Partial<Sent>).text && <HandoffRecovery message={state.settings as Sent} folder={folder} />}
              {limit && !moves.active && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
                  <span className="text-wait">{limit.text.replace(": limit reached", " has reached its limit")}</span>
                  <Button size="sm" variant="outline" onClick={() => void holdForReset()}>Send at reset</Button>
                  {other && <Button size="sm" onClick={() => moveTo(other.tool)}>Try with {other.name} in a new thread</Button>}
                  {limit.tool !== "grok" && <SwitchAccount tool={limit.tool} onAgain={() => submit(limit.message)} />}
                </div>
              )}
              {held && !limit && <p className="text-sm text-muted-foreground">{held}</p>}
              {plan && !running && !moves.active && (
                <Button size="sm" className="self-start" onClick={() => {
                  update(key, { plan: undefined, settings: { ...state.settings, access: "edit" } })
                  submit({ ...plan, access: "edit", files: [], text: "Go ahead and carry out the plan." })
                }}>Run this plan</Button>
              )}
              {saved && !!turns.length && <ThreadTotal chat={saved} />}
            </MessageScrollerContent>
            </div>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <div className="mx-auto w-full max-w-[51rem] px-6 pb-5">
        {composer}
      </div>
    </div>
  )
}

/** Starts a copy of this thread in the same folder, or in a new worktree. */
function ForkButtons({ chat, folder }: { chat: Chat; folder: string }) {
  const fork = useForkThread()
  const [note, setNote] = useState("")
  const go = async (own: boolean) => {
    setNote("")
    let where = folder || chat.cwd
    if (own) {
      try {
        where = (await gyoza.copy(where, "fork")).path
      } catch (x) {
        setNote(String(x).replace(/^Error: /, "") || "Could not make a copy")
        return
      }
    }
    fork(chat, where)
  }
  return (
    <>
      <Button variant="ghost" size="sm" className="md:@max-[340px]/thread:hidden" onClick={() => void go(false)}>
        <GitForkIcon /> <span className="@max-[640px]/thread:sr-only">Fork</span>
      </Button>
      {!isCopy(folder || chat.cwd) && (
        <Button variant="ghost" size="sm" className="md:@max-[520px]/thread:hidden" onClick={() => void go(true)}>New copy</Button>
      )}
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </>
  )
}

/** Where this thread came from and where it continues, each as a link to that thread. */
function HandoverLinks({ chat, thread }: { chat: Chat; thread?: Thread }) {
  const from = chat.handedFrom ?? thread?.handedFrom
  const to = chat.handedTo ?? thread?.handedTo
  if (!from && !to) return null
  const name = (id: string) => (id.startsWith("codex:") ? "Codex" : id.startsWith("grok:") ? "Grok Build" : "Claude")
  const link = (id: string, label: string, Arrow: typeof ArrowLeftIcon) => (
    <Button variant="ghost" size="sm" className="md:@max-[340px]/thread:hidden" nativeButton={false} render={<Link to={threadPath({ id })} />}>
      <Arrow className="size-3.5" /> {label}
    </Button>
  )
  return (
    <>
      {to && link(to, `Continued in ${name(to)}`, ArrowRightIcon)}
      {from && link(from, `Continued from ${name(from)}`, ArrowLeftIcon)}
    </>
  )
}
