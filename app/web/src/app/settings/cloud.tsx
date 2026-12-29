import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckIcon, CircleIcon, MessageSquareIcon, PlugIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { CLOUD } from "@/app/settings/cloud-list"
import { past } from "@/app/settings/past"
import { Confirm, CopyButton, Failed, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { desktop, gyoza, type TeamCheck } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

/** One setup step, ticked only when the engine checked it just now. */
function Step({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <li className="flex gap-2">
      {done ? <CheckIcon aria-label="Done" className="mt-0.5 size-3.5 shrink-0 text-yuzu" /> : <CircleIcon aria-label="Not yet" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
      <span className={cn(!done && "text-muted-foreground")}>{children}</span>
    </li>
  )
}

function Steps({ label, check, wakes }: { label: string; check: TeamCheck; wakes: boolean }) {
  return (
    <ul aria-label={`${label} setup`} className="flex flex-col gap-1.5">
      <Step done={check.server}>{check.server ? "Gyoza's team server runs on this computer." : <>Start Gyoza's team server: <code>gyoza team serve</code></>}</Step>
      <Step done={check.public}>
        {check.public ? `${check.address} reaches it.`
          : check.address ? `${check.address} does not answer as Gyoza's team server yet.`
            : <>No public https address yet. Put one ending in /mcp in <code>~/.gyoza/team/address</code>.</>}
      </Step>
      <Step done={check.linked}>{check.linked ? "Its link and key are made." : "Make its link."}</Step>
      <Step done={!!check.seen}>{check.seen ? `${label} reached Gyoza ${past(check.seen)}.` : check.linked ? `Waiting for ${label} to connect with its link.` : `Then ${label} connects with it.`}</Step>
      {wakes && <Step done={check.wakes}>{check.wakes ? "Messages wake it." : "Optional: let messages wake it."}</Step>}
    </ul>
  )
}

/** Joins through one link that holds the agent's key. Setup checks each step, and Disconnect revokes the key. */
export function CloudRow({ name, label, about, join, header, wake }: (typeof CLOUD)[number]) {
  const queries = useQueryClient()
  const [open, setOpen] = useState(false)
  const [waking, setWaking] = useState(false)
  const [reads, setReads] = useState(false)
  const [url, setUrl] = useState("")
  const [key, setKey] = useState("")
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team })
  const cloud = team.data?.find((m) => m.where === "cloud" && m.name === name)
  const check = useQuery({ queryKey: ["team-check", name], queryFn: () => gyoza.teamCheck(name), enabled: open,
    refetchInterval: (q) => (q.state.data?.linked && !q.state.data.seen ? 5_000 : false) })
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ["team"] }), queries.invalidateQueries({ queryKey: ["team-check", name] })])
  const link = useMutation({
    mutationFn: async () => {
      const made = await gyoza.teamLink(name)
      if (!cloud && reads) await gyoza.teamHistory(name, true).catch(async (e) => { await gyoza.teamRemove(name); throw e })
      return made
    },
    onSettled: refresh,
  })
  const history = useMutation({ mutationFn: (on: boolean) => gyoza.teamHistory(name, on), onSettled: refresh })
  const remove = useMutation({ mutationFn: () => gyoza.teamRemove(name), onSuccess: () => { link.reset(); setReads(false) }, onSettled: refresh })
  const save = useMutation({
    mutationFn: (on: boolean) => gyoza.teamWake(name, on ? url : "", on ? key : ""),
    onSuccess: () => { setWaking(false); setUrl(""); setKey(""); void refresh() },
  })
  const [server, secret] = (link.data ?? "").split("?key=")
  const noAddress = link.error instanceof Error && link.error.message.includes("public address")
  const state = !cloud ? "Not connected." : cloud.seen ? `Connected, last here ${past(cloud.seen)}.` : "Link made, not connected yet."
  return (
    <div role="listitem">
      <Row title={label}
        about={<>{state} {about}{cloud && <> {cloud.history ? "It can read your coding threads and add tickets." : "It sees only messages sent to it."}{" "}
          {cloud.wakes ? "Messages wake it." : "It reads messages when it next checks."}</>}</>}>
        {cloud && <Button variant="ghost" size="sm" render={<Link to={`/personal/${name}`} />}><MessageSquareIcon /> Open chat</Button>}
        {cloud && <Confirm label="Disconnect" title={`Disconnect ${label}?`}
          about={`Its key stops working at once, so it can no longer read or send anything through Gyoza. Remove the Gyoza connector in ${label} too. Messages already said stay on its page.`}
          onYes={() => remove.mutate()} />}
        <Button variant={cloud ? "ghost" : "outline"} size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{!open && !cloud && <PlugIcon />}{open ? "Hide setup" : cloud ? "Setup" : "Connect"}</Button>
      </Row>
      {open && (
        <div className="flex flex-col gap-3 px-3 pb-3 text-sm">
          {check.data ? <Steps label={label} check={check.data} wakes={!!wake} />
            : check.isError ? <Failed text="Could not check the setup." retry={() => check.refetch()} /> : <p className="text-muted-foreground">Checking…</p>}
          {check.data && <Button variant="ghost" size="sm" className="self-start" disabled={check.isFetching} onClick={() => check.refetch()}>Check again</Button>}
          {(cloud || desktop) && <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
            <div className="min-w-0">
              <p className="font-medium">Coding history</p>
              <p className="text-xs text-muted-foreground">On, it can list and read your coding threads from the last two months and add tickets. Off, it sees only messages sent to it. Gyoza never reads its own past chats.</p>
            </div>
            <Switch aria-label={`${label} coding history`} checked={cloud ? !!cloud.history : reads} disabled={history.isPending}
              onCheckedChange={(on) => (cloud ? history.mutate(on) : setReads(on))} />
          </div>}
          <p className="text-muted-foreground">{join} The key lets anyone who has it act as {label}, so paste it nowhere else.</p>
          {!desktop && <p className="text-muted-foreground">The link holds a key, so it is shown only in the desktop app, or by <code>gyoza team link {name}</code> on this computer.</p>}
          {desktop && !link.data && <Button size="sm" className="self-start" disabled={link.isPending || team.isPending} onClick={() => link.mutate()}>{cloud ? "Show its link" : "Make its link"}</Button>}
          {link.data && (header ? (
            <>
              <div className="flex gap-2"><Input readOnly aria-label="Server address" value={server} onFocus={(e) => e.target.select()} /><CopyButton text={server} /></div>
              <div className="flex gap-2"><Input readOnly aria-label="Authorization header value" value={`Bearer ${secret}`} onFocus={(e) => e.target.select()} /><CopyButton text={`Bearer ${secret}`} /></div>
            </>
          ) : <div className="flex gap-2"><Input readOnly aria-label="Connect link" value={link.data} onFocus={(e) => e.target.select()} /><CopyButton text={link.data} /></div>)}
          {link.isError && <Failed text={noAddress ? "Set a public https address first, then make the link." : "Could not make the link here. Open Settings in the desktop app."} />}
          {remove.isError && <Failed text={`Could not disconnect ${label}.`} />}
          {wake && cloud && (cloud.wakes
            ? <Button variant="ghost" size="sm" className="self-start" disabled={save.isPending} onClick={() => save.mutate(false)}>Stop waking it</Button>
            : !waking ? <Button variant="ghost" size="sm" className="self-start" onClick={() => setWaking(true)}>Wake it</Button>
              : (
                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(true) }}>
                  <p className="text-muted-foreground">{wake}</p>
                  <Input aria-label="Webhook address" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
                  <div className="flex gap-2">
                    <Input aria-label="Webhook key" type="password" autoComplete="off" placeholder="Key" value={key} onChange={(e) => setKey(e.target.value)} />
                    <Button type="submit" size="sm" disabled={!url.trim() || !key.trim() || save.isPending}>Save</Button>
                  </div>
                </form>
              ))}
          {save.isError && <Failed text="Not saved. Paste the https address and the key." />}
        </div>
      )}
    </div>
  )
}
