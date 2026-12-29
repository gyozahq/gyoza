import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { Link } from "react-router"

import { useNewThread, usePlans } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Pick } from "@/app/settings/parts"
import { accessFor, type Access } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { gyoza, type Tool } from "@/lib/gyoza"
import { forget, keepHandoff, kept, withSummary } from "@/lib/handoff"

const clean = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /, "")

/** Hands a saved thread to another signed-in agent with a preview, or asks a teammate's agent
 * from the thread. Nothing runs or is shared until the person presses the button. */
export function HandoffDialog({ open, onOpenChange, chat, folder, tool, access, initialTool }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  chat: string
  folder: string
  tool: Tool
  access?: Access
  initialTool?: Tool
}) {
  const plans = usePlans(open)
  const startNew = useNewThread()
  const queries = useQueryClient()
  const [tab, setTab] = useState("agent")
  const [target, setTarget] = useState<Tool | "">("")
  const [text, setText] = useState("")
  const [to, setTo] = useState("")
  const [question, setQuestion] = useState("")
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [sending, setSending] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (!open) return
    started.current = false
    shown.current = ""
    setAck(false)
    setTab("agent")
    setTarget(initialTool ?? "")
    setText("")
    setQuestion("")
    setNotice("")
    setError("")
  }, [open, chat, initialTool])

  const restored = open && target ? kept(chat, target) : undefined
  const [ack, setAck] = useState(false)
  const shown = useRef("")
  const made = useQuery({ queryKey: ["handover", chat], queryFn: () => gyoza.handover(chat), enabled: open && !!chat, staleTime: Infinity })
  useEffect(() => {
    if (!made.data || !target) return
    if (!text) setText(restored?.text ?? made.data.text)
    if (shown.current !== target) { shown.current = target; setAck(false); setText(restored?.text ?? made.data.text) }
  }, [made.data, text, restored, target])

  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, enabled: open, staleTime: 60_000 })
  const ws = workspace.data
  const offered = (plans.data ?? []).filter((p) => p.signed_in || p.models.some((m) => m.id.includes("/")))
  const others = offered.filter((p) => p.tool !== tool)
  const teammates = (ws?.members ?? []).filter((m) => !m.you && m.name)
  const options = teammates.flatMap((m) => {
    const off = m.messages === false ? " (messages off)" : ""
    return [
      { value: `${m.name}/claude`, label: `${m.name}/claude${off}` },
      { value: `${m.name}/codex`, label: `${m.name}/codex${off}` },
      { value: m.name, label: `${m.name} (person)${off}` },
    ]
  })
  const chosen = to || options[0]?.value || ""

  const handoff = () => {
    if (!target || !made.data || !text.trim() || started.current || (restored && !ack)) return
    started.current = true
    keepHandoff(chat, target, text.trim())
    onOpenChange(false)
    startNew(folder, {
      tool: target, model: "", effort: "", access: accessFor(target, access), browser: "", own: false, from: "",
      without: [], off: [], text: text.trim(), files: [], handover: chat, title: made.data.title,
    })
  }

  const ask = async () => {
    if (!chosen || !question.trim() || sending) return
    setSending(true)
    setError("")
    setNotice("")
    try {
      const said = await gyoza.teamSend(chosen, question.trim(), { thread: chat })
      setQuestion("")
      setNotice(said)
      await queries.invalidateQueries({ queryKey: ["team-messages"] })
    } catch (e) { setError(clean(e)) }
    finally { setSending(false) }
  }

  const addSummary = () => {
    if (!made.data) return
    setQuestion((q) => withSummary(q, made.data.text))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass-card max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Hand off this thread</DialogTitle>
          <DialogDescription>Continue the conversation in another agent, or ask a teammate's agent. Nothing is shared or run until you confirm.</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={(v) => { setTab(String(v)); setError(""); setNotice("") }}>
          <TabsList className="w-full">
            <TabsTrigger value="agent">Another agent</TabsTrigger>
            <TabsTrigger value="teammate">A teammate</TabsTrigger>
          </TabsList>
          <TabsContent value="agent" className="flex min-w-0 flex-col gap-3 pt-2">
            {others.length ? (
              <>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">Continue in</span>
                  <div className="flex flex-wrap gap-2">
                    {others.map((p) => (
                      <Button key={p.tool} type="button" size="sm" variant={target === p.tool ? "default" : "outline"} onClick={() => setTarget(p.tool)}>
                        <ToolLogo tool={p.tool} /> {p.name}
                      </Button>
                    ))}
                  </div>
                </div>
                {target && (
                  <>
                    <label className="flex min-w-0 flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted-foreground">Message shared with {others.find((p) => p.tool === target)?.name}</span>
                      {made.isPending ? <p className="text-xs text-muted-foreground">Writing the summary…</p> : made.isError ? (
                        <p role="alert" className="text-xs text-destructive">{clean(made.error)}</p>
                      ) : (
                        <Textarea aria-label="Handoff message" className="max-h-60 min-h-32 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />
                      )}
                    </label>
                    {restored && (
                      <div role="group" aria-label="Earlier handoff attempt" className="flex flex-col gap-2 rounded-lg border p-2 text-xs text-muted-foreground">
                        <p>You sent this thread to {others.find((p) => p.tool === target)?.name} from here{restored.at ? ` at ${new Date(restored.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}, and it may have reached the agent. Your message is kept, not re-sent. Check the project's threads before sending a separate copy.</p>
                        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                          <span>I understand this may make a separate copy.</span></label>
                        <button type="button" className="self-start underline" onClick={() => { forget(chat, target); setAck(false); setText(made.data!.text) }}>Discard and use a fresh summary</button>
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground">Starts a new thread in this project and sends only this message. {others.find((p) => p.tool === target)?.name} starts on it right away and can read the project folder.</p>
                  </>
                )}
                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
                  <Button type="button" size="sm" disabled={!target || !made.data || !text.trim() || (!!restored && !ack)} onClick={handoff}>
                    {target ? `Continue in ${others.find((p) => p.tool === target)?.name}` : "Pick an agent"}
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                No other agent is signed in on this computer. <Link className="underline" to="/settings/connections" onClick={() => onOpenChange(false)}>Connect a plan</Link> first.
              </p>
            )}
          </TabsContent>
          <TabsContent value="teammate" className="flex min-w-0 flex-col gap-3 pt-2">
            {workspace.isPending ? <p className="text-sm text-muted-foreground">Loading the workspace…</p> : !ws?.space ? (
              <div className="flex flex-col items-start gap-2">
                <p className="text-sm text-muted-foreground">Teammate agent messages go through a private team git repo. Connect one and invite your teammate there first.</p>
                <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/team" onClick={() => onOpenChange(false)} />}>Open team settings</Button>
              </div>
            ) : !ws.messages ? (
              <div className="flex flex-col items-start gap-2">
                <p className="text-sm text-muted-foreground">Teammate messages are off on this computer. Both people must turn them on before anything can be sent.</p>
                <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/team/org" onClick={() => onOpenChange(false)} />}>Open teammate messages</Button>
              </div>
            ) : !options.length ? (
              <div className="flex flex-col items-start gap-2">
                <p className="text-sm text-muted-foreground">No teammates in this workspace yet. Invite someone in team settings, then sync.</p>
                <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/team" onClick={() => onOpenChange(false)} />}>Open team settings</Button>
              </div>
            ) : (
              <form className="flex min-w-0 flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void ask() }}>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Pick label="Send to" value={chosen} options={options} disabled={sending} onChange={setTo} />
                  <Button type="button" variant="ghost" size="xs" disabled={!made.data || question.includes(made.data.text)} onClick={addSummary}>{made.data && question.includes(made.data.text) ? "Summary added" : "Add thread summary"}</Button>
                </div>
                <Textarea aria-label="Message to a teammate agent" placeholder="Ask a teammate's agent a question…" rows={4} value={question} disabled={sending} onChange={(e) => setQuestion(e.target.value)} />
                <p className="text-xs text-muted-foreground">Only this message is shared. It is stored in the shared team repo, readable by everyone with repo access. Nothing runs automatically: your teammate chooses to answer.</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
                  <Button type="submit" size="sm" disabled={!chosen || !question.trim() || sending}>{sending ? "Sending…" : "Ask teammate"}</Button>
                </div>
              </form>
            )}
            {workspace.isError && <p role="alert" className="text-xs text-destructive">Could not load the workspace.</p>}
          </TabsContent>
        </Tabs>
        {(notice || error) && <p role={error ? "alert" : "status"} className={`text-sm ${error ? "text-destructive" : "text-good"}`}>{error || notice}</p>}
      </DialogContent>
    </Dialog>
  )
}
