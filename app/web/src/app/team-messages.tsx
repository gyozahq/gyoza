import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "react-router"
import { useEffect, useState } from "react"

import { Pick } from "@/app/settings/parts"
import { AgentConversation, type AgentMessage } from "@/components/agent-conversation"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { gyoza } from "@/lib/gyoza"

const preview = (text: string) => (text.length > 90 ? text.slice(0, 87) + "…" : text)
const clean = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /, "")

/** What is half written, kept while the page is away, such as when a conversation is opened and closed. */
const draft: { replying: AgentMessage | null; kept: Map<string, { to: string; text: string }> } = { replying: null, kept: new Map() }
const slot = (m: AgentMessage | null) => (m ? m.root ?? m.id : "")

/** Opt-in, addressed send and correlated reply for teammate agent messages on the Team page. */
export function TeamMessages() {
  const queries = useQueryClient()
  const navigate = useNavigate()
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 })
  const ws = workspace.data
  const [limit, setLimit] = useState(50)
  const messages = useQuery({
    queryKey: ["team-messages", "team", limit], queryFn: () => gyoza.teamMessages({ limit }), refetchInterval: 10_000,
  }).data ?? []
  const [replying, setReplying] = useState<AgentMessage | null>(draft.replying)
  const [to, setTo] = useState(draft.kept.get(slot(draft.replying))?.to ?? "")
  const [text, setText] = useState(draft.kept.get(slot(draft.replying))?.text ?? "")
  useEffect(() => {
    draft.replying = replying
    if (text || to) draft.kept.set(slot(replying), { to, text })
    else draft.kept.delete(slot(replying))
  }, [to, text, replying])
  const show = (m: AgentMessage | null, fallbackTo: string) => {
    const kept = draft.kept.get(slot(m))
    setReplying(m)
    setTo(kept?.to ?? fallbackTo)
    setText(kept?.text ?? "")
  }
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")

  const refresh = () => queries.invalidateQueries({ queryKey: ["team-messages"] })
  const opt = useMutation({
    mutationFn: (on: boolean) => gyoza.changeWorkspace("messages", on ? "on" : "off"),
    onSuccess: async (_, on) => {
      setError("")
      setNotice(on ? "Teammate messages are on for this computer." : "Teammate messages are off for this computer. Messages already in the repo stay there.")
      await queries.invalidateQueries({ queryKey: ["workspace"] })
      await refresh()
    },
    onError: (e) => setError(clean(e)),
  })
  const sync = useMutation({
    mutationFn: () => gyoza.changeWorkspace("sync"),
    onSuccess: async () => { setError(""); await queries.invalidateQueries({ queryKey: ["workspace"] }); await refresh() },
    onError: (e) => setError(clean(e)),
  })
  const send = useMutation({
    mutationFn: (input: { to: string; text: string; replyTo?: string }) =>
      gyoza.teamSend(input.to, input.text, input.replyTo ? { replyTo: input.replyTo } : undefined),
    onSuccess: async (said) => {
      draft.kept.delete(slot(replying))
      show(null, "")
      setError("")
      setNotice(said)
      await refresh()
    },
    onError: (e) => setError(clean(e)),
  })

  const teammates = (ws?.members ?? []).filter((m) => !m.you && m.name)
  const options = teammates.flatMap((m) => {
    const off = m.messages === false ? " (messages off)" : ""
    return [
      { value: `${m.name}/claude`, label: `${m.name}/claude${off}` },
      { value: `${m.name}/codex`, label: `${m.name}/codex${off}` },
      { value: m.name, label: `${m.name} (person)${off}` },
    ]
  })
  const chosen = replying ? to : (to || options[0]?.value || "")
  const pickOptions = replying && chosen && !options.some((o) => o.value === chosen)
    ? [{ value: chosen, label: chosen.endsWith("/you") ? `${chosen.slice(0, -4)} (person)` : chosen }, ...options]
    : options
  const incoming = (m: AgentMessage) => !!ws && m.to_person === ws.me.name && m.from_person !== ws.me.name

  const startReply = (m: AgentMessage) => {
    show(m, m.from ?? "")
    setNotice("")
    setError("")
  }
  const cancelReply = () => {
    draft.kept.delete(slot(replying))
    show(null, "")
  }

  if (workspace.isPending) return null
  if (!ws) return <p className="text-sm text-destructive">Could not load the workspace.</p>

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {!ws.space ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border p-4 text-sm">
          <p className="text-muted-foreground">
            Teammate agent messages go through a private team git repo. Connect one first, then both people turn messages on. Nothing runs automatically when a message arrives.
          </p>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/team" />}>Open team settings</Button>
        </div>
      ) : (
        <div className="glass-card flex min-w-0 flex-col gap-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-medium text-foreground">Teammate messages {ws.messages ? "on" : "off"}</p>
              <p className="text-sm text-muted-foreground">
                Off by default, and both people must turn it on. Every addressed question and reply is stored in the shared team repo, readable by everyone with repo access. A message never starts an agent; you or your teammate choose to answer.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? "Syncing…" : "Sync now"}</Button>
              <Switch aria-label="Teammate messages" checked={!!ws.messages} disabled={opt.isPending} onCheckedChange={(on) => opt.mutate(on)} />
            </div>
          </div>
          {ws.messages && (
            <form className="flex min-w-0 flex-col gap-2" onSubmit={(e) => {
              e.preventDefault()
              if (chosen && text.trim() && !send.isPending) send.mutate({ to: chosen, text: text.trim(), replyTo: replying?.id })
            }}>
              {replying && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-secondary px-2.5 py-1.5 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1">Replying to {replying.from ?? "teammate"}: “{preview(replying.text)}”</span>
                  <Button type="button" variant="ghost" size="xs" onClick={cancelReply}>Cancel</Button>
                </div>
              )}
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Pick label="Send to" value={chosen} options={pickOptions} disabled={!!replying || send.isPending} onChange={setTo} />
                {!options.length && <span className="text-sm text-muted-foreground">No teammates in this workspace yet. Connect the team repo, then sync.</span>}
              </div>
              <Textarea
                aria-label={replying ? "Reply to teammate" : "Message to a teammate agent"}
                placeholder={replying ? "Write your reply…" : "Ask a teammate's agent a question…"}
                value={text} rows={3} disabled={!chosen || send.isPending}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">Stored in the team repo; everyone with access can read it. Nothing runs automatically.</span>
                <Button type="submit" size="sm" disabled={!chosen || !text.trim() || send.isPending}>
                  {send.isPending ? "Sending…" : replying ? "Send reply" : "Send"}
                </Button>
              </div>
            </form>
          )}
          {(notice || error || opt.error || sync.error) && (
            <p role={error || opt.error || sync.error ? "alert" : "status"} className={`text-sm ${error || opt.error || sync.error ? "text-destructive" : "text-good"}`}>
              {error || (opt.error && clean(opt.error)) || (sync.error && clean(sync.error)) || notice}
            </p>
          )}
        </div>
      )}
      <AgentConversation
        messages={messages}
        title="Conversations"
        empty="No teammate messages yet."
        onReply={ws.space && ws.messages ? startReply : undefined}
        replyable={incoming}
        onOpen={(root) => navigate(`/conversation/${encodeURIComponent(root)}`)}
      />
      {messages.length >= limit && (
        <div><Button variant="outline" size="sm" onClick={() => setLimit(limit + 50)}>Show older</Button></div>
      )}
    </div>
  )
}
