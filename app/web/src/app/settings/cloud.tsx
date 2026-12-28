import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router"

import { Failed, past, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { gyoza } from "@/lib/gyoza"

/** Personal agents that run in their maker's cloud. */
export const CLOUD = [
  { name: "grok", label: "Grok Bot", join: "In Grok Bot: Connect apps, Add a custom connector, Remote HTTPS, then paste the link.",
    wake: "To let messages wake it: in Grok Bot's desktop app make a routine with a Webhook trigger that says \"Do what the message asks, then answer the way it says\". Paste its address and key here." },
  { name: "muse", label: "Muse", join: "In Muse: Settings, Connectors, add a custom one, then paste the link.",
    wake: "" },
]
export const cloudLabel = (name: string) => CLOUD.find((c) => c.name === name)?.label ?? name

/** Joins through one link that holds the agent's key, and says how a message can wake it. */
export function CloudRow({ name, label, join, wake }: (typeof CLOUD)[number]) {
  const queries = useQueryClient()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState("")
  const [key, setKey] = useState("")
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team })
  const refresh = () => queries.invalidateQueries({ queryKey: ["team"] })
  const cloud = team.data?.find((m) => m.where === "cloud" && m.name === name)
  const link = useMutation({
    mutationFn: async () => {
      const made = await gyoza.teamLink(name)
      return { url: made, copied: await navigator.clipboard.writeText(made).then(() => true, () => false) }
    },
    onSuccess: refresh,
  })
  const save = useMutation({
    mutationFn: (on: boolean) => gyoza.teamWake(name, on ? url : "", on ? key : ""),
    onSuccess: () => { setOpen(false); setUrl(""); setKey(""); refresh() },
  })
  return (
    <div role="listitem">
      <Row title={label}
        about={<>{cloud?.seen ? `Last here ${past(cloud.seen)}. ` : "Not connected yet. "}{!cloud?.seen && <>{join} The link holds a key, so paste it nowhere else. </>}
          {cloud && (cloud.wakes ? "Messages wake it." : "It reads messages when it next checks.")}{" "}
          It can read your coding threads and add tickets, and you can turn that off on its page.</>}>
        {cloud && <Button variant="ghost" size="sm" render={<Link to={`/personal/${name}`} />}>Open chat</Button>}
        {wake && <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => (cloud?.wakes ? save.mutate(false) : setOpen(!open))}>{cloud?.wakes ? "Stop waking it" : "Wake it"}</Button>}
        <Button variant="outline" size="sm" disabled={link.isPending || team.isPending} onClick={() => link.mutate()}>{link.data?.copied ? "Copied" : "Copy connect link"}</Button>
      </Row>
      {open && (
        <form className="flex flex-col gap-2 px-3 pb-3 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate(true) }}>
          <p className="text-muted-foreground">{wake}</p>
          <Input aria-label="Webhook address" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="flex gap-2">
            <Input aria-label="Webhook key" type="password" autoComplete="off" placeholder="Key" value={key} onChange={(e) => setKey(e.target.value)} />
            <Button type="submit" size="sm" disabled={!url.trim() || !key.trim() || save.isPending}>Save</Button>
          </div>
        </form>
      )}
      {save.isError && <div className="px-3 pb-3"><Failed text="Not saved. Paste the https address and the key." /></div>}
      {link.data && !link.data.copied && <div className="px-3 pb-3"><Input readOnly value={link.data.url} aria-label="Connect link" onFocus={(e) => e.target.select()} /></div>}
      {link.isError && <div className="px-3 pb-3"><Failed text="Could not make the link here. Open Settings in the desktop app." /></div>}
    </div>
  )
}
