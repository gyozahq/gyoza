import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useParams } from "react-router"
import { Streamdown } from "streamdown"

import { Page } from "@/app/page"
import { CLOUD, cloudLabel } from "@/app/settings/cloud-list"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { ago, gyoza } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const who = (name: string) => (name === "you" ? "You" : name === "claude" ? "Claude Code" : name === "codex" ? "Codex" : cloudLabel(name))
/** How a message reached Gyoza: a cloud agent only through its own key, a local agent as a run on this computer. */
const via = (from: string) => (CLOUD.some((c) => c.name === from) ? " · through its Gyoza link" : from === "claude" || from === "codex" ? " · run on this computer" : "")
const short = (text: string) => { const line = text.split("\n").join(" ").trim(); return line.length > 80 ? `${line.slice(0, 80)}…` : line }

/** Everything said between a personal agent in the cloud and the person or their coding agents. */
export function PersonalPage() {
  const { name = "" } = useParams()
  const queries = useQueryClient()
  const [text, setText] = useState("")
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team })
  const [limit, setLimit] = useState(50)
  const messages = useQuery({ queryKey: ["team-messages", "personal", name, limit], queryFn: () => gyoza.teamMessages({ member: name, limit: limit + 1 }), refetchInterval: 3_000 })
  const member = team.data?.find((m) => m.name === name && m.where === "cloud")
  const mac = team.data?.some((m) => m.name === name && m.where === "this Mac")
  const gone = !!team.data && !member && !mac
  const fetched = (messages.data ?? []).filter((m) => m.from === name || m.to === name)
  const rows = fetched.slice(-limit)
  const byId = new Map(rows.map((m) => [m.id, m]))
  const last = rows.at(-1)?.id
  const older = (messages.data?.length ?? 0) > limit
  const shown = rows.map((m) => m.id).join(",")
  const send = useMutation({
    mutationFn: (message: string) => gyoza.teamSend(name, message),
    onError: (_, message) => setText((typed) => typed || message),
    onSettled: () => queries.invalidateQueries({ queryKey: ["team-messages"] }),
  })
  const history = useMutation({
    mutationFn: (on: boolean) => gyoza.teamHistory(name, on),
    onSettled: () => queries.invalidateQueries({ queryKey: ["team"] }),
  })
  useEffect(() => {
    if (shown) gyoza.teamRead(name, shown).then(() => queries.invalidateQueries({ queryKey: ["team"] }), () => {})
  }, [shown, name, queries])
  useEffect(() => {
    window.scrollTo({ top: document.body.scrollHeight })
  }, [last])
  const go = () => {
    if (!text.trim() || send.isPending || gone) return
    send.mutate(text.trim())
    setText("")
  }
  return (
    <Page title={who(name)}>
      {member && (!member.seen || !member.wakes) && <p className="-mt-3 text-sm text-muted-foreground">{member.seen ? "It reads messages when it next checks." : "Not connected yet: it has not used its link."} <Link className="underline underline-offset-4" to="/settings/connections">Connection settings</Link></p>}
      {gone && <p className="-mt-3 text-sm text-muted-foreground">Not connected. Its link no longer works, and what was said before stays here. <Link className="underline underline-offset-4" to="/settings/connections">Connect it</Link></p>}
      {member && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
          <div className="min-w-0">
            <p className="font-medium">Coding history</p>
            <p className="text-xs text-muted-foreground">On, it can list and read your recent coding threads and add tickets to a project&apos;s To-do.</p>
          </div>
          <Switch aria-label="Coding history" checked={!!member.history} disabled={history.isPending} onCheckedChange={(on) => history.mutate(on)} />
        </div>
      )}
      <div className="flex flex-col gap-6">
        {older && <Button variant="outline" size="sm" className="self-center" onClick={() => setLimit((n) => n + 50)}>Show older</Button>}
        {messages.isError && <p className="text-sm text-destructive">Gyoza could not read the messages.</p>}
        {!rows.length && !messages.isPending && <p className="text-sm text-muted-foreground">Nothing yet. What you, Claude Code and Codex say to it, and its answers, show here.</p>}
        {rows.map((m) => (
          <div key={m.id} className={cn("flex max-w-[85%] flex-col gap-1", m.from === "you" && "items-end self-end")}>
            <span className="text-xs text-muted-foreground">{who(m.from)}{m.to !== "you" && m.from !== "you" && ` to ${who(m.to)}`} · {ago(m.at)}{via(m.from)}{m.from !== name && m.status === "unread" && " · not read yet"}{m.from !== name && m.status === "replied" && " · answered"}</span>
            {m.reply_to && <span className="text-xs text-muted-foreground">{byId.has(m.reply_to) ? `Answering ${byId.get(m.reply_to)!.from === "you" ? "you" : who(byId.get(m.reply_to)!.from)}: “${short(byId.get(m.reply_to)!.text)}”` : "Answering an earlier message"}</span>}
            <Streamdown className={cn("text-[0.9375rem] leading-relaxed", m.from === "you" && "rounded-2xl bg-muted px-4 py-2")}>{m.text}</Streamdown>
          </div>
        ))}
      </div>
      {!mac && <div className="sticky bottom-0 -mb-16 flex flex-col gap-2 pt-2 pb-5">
        {(send.isError || send.data?.includes("not woken")) && <p className="text-sm text-wait">{send.isError ? "Your message was not sent." : send.data}</p>}
        <InputGroup className="glass-thick rounded-3xl opacity-100!">
          <InputGroupTextarea className="max-h-40 min-h-12 px-4 pt-3.5" placeholder={gone ? `Connect ${cloudLabel(name)} to message it` : `Message ${cloudLabel(name)}`} aria-label={`Message ${cloudLabel(name)}`} value={text} disabled={gone}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              go()
            }} />
          <InputGroupAddon align="block-end" className="px-2.5 pb-2.5">
            <InputGroupButton size="icon-sm" variant="secondary" className="ml-auto rounded-full" disabled={!text.trim() || send.isPending || gone} onClick={go} aria-label="Send"><ArrowUpIcon /></InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>}
    </Page>
  )
}
