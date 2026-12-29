import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useParams } from "react-router"
import { Streamdown } from "streamdown"

import { Page } from "@/app/page"
import { cloudLabel } from "@/app/settings/cloud-list"
import { Switch } from "@/components/ui/switch"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { ago, gyoza } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const who = (name: string) => (name === "you" ? "You" : name === "claude" ? "Claude Code" : name === "codex" ? "Codex" : cloudLabel(name))

/** Everything said between a personal agent in the cloud and the person or their coding agents. */
export function PersonalPage() {
  const { name = "" } = useParams()
  const queries = useQueryClient()
  const [text, setText] = useState("")
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team })
  const messages = useQuery({ queryKey: ["team-messages"], queryFn: () => gyoza.teamMessages(), refetchInterval: 3_000 })
  const member = team.data?.find((m) => m.name === name && m.where === "cloud")
  const rows = (messages.data ?? []).filter((m) => m.from === name || m.to === name)
  const last = rows.at(-1)?.id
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
    if (last) gyoza.teamRead().then(() => queries.invalidateQueries({ queryKey: ["team"] }), () => {})
    window.scrollTo({ top: document.body.scrollHeight })
  }, [last, queries])
  const go = () => {
    if (!text.trim() || send.isPending) return
    send.mutate(text.trim())
    setText("")
  }
  return (
    <Page title={cloudLabel(name)}>
      {member && !member.wakes && <p className="-mt-3 text-sm text-muted-foreground">It reads messages when it next checks. <Link className="underline underline-offset-4" to="/settings/connections">Connection settings</Link></p>}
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
        {messages.isError && <p className="text-sm text-destructive">Gyoza could not read the messages.</p>}
        {!rows.length && !messages.isPending && <p className="text-sm text-muted-foreground">Nothing yet. What you, Claude Code and Codex say to it, and its answers, show here.</p>}
        {rows.map((m) => (
          <div key={m.id} className={cn("flex max-w-[85%] flex-col gap-1", m.from === "you" && "items-end self-end")}>
            <span className="text-xs text-muted-foreground">{who(m.from)}{m.to !== "you" && m.from !== "you" && ` to ${who(m.to)}`} · {ago(m.at)}{m.from !== name && m.status === "unread" && " · not read yet"}</span>
            <Streamdown className={cn("text-[0.9375rem] leading-relaxed", m.from === "you" && "rounded-2xl bg-muted px-4 py-2")}>{m.text}</Streamdown>
          </div>
        ))}
      </div>
      <div className="sticky bottom-0 -mb-16 flex flex-col gap-2 pt-2 pb-5">
        {(send.isError || send.data?.includes("not woken")) && <p className="text-sm text-wait">{send.isError ? "Your message was not sent." : send.data}</p>}
        <InputGroup className="glass-thick rounded-3xl opacity-100!">
          <InputGroupTextarea className="max-h-40 min-h-12 px-4 pt-3.5" placeholder={`Message ${cloudLabel(name)}`} aria-label={`Message ${cloudLabel(name)}`} value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              go()
            }} />
          <InputGroupAddon align="block-end" className="px-2.5 pb-2.5">
            <InputGroupButton size="icon-sm" variant="secondary" className="ml-auto rounded-full" disabled={!text.trim() || send.isPending} onClick={go} aria-label="Send"><ArrowUpIcon /></InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </Page>
  )
}
