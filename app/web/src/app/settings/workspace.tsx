import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Rows, Section } from "@/app/page"
import { past } from "@/app/settings/past"
import { Confirm, CopyButton, Failed, Loading, Row } from "@/app/settings/parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { gyoza } from "@/lib/gyoza"

/** A name that saves when you press Enter or leave the box. */
function Name({ label, value, onSave }: { label: string; value: string; onSave: (value: string) => void }) {
  return (
    <Input
      key={value} aria-label={label} defaultValue={value} className="w-56"
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={(e) => {
        const next = e.target.value.trim()
        if (next && next !== value) onSave(next)
        else e.target.value = value
      }}
    />
  )
}

/** Joins or starts a team: everyone uses the same private repo. */
function Connect({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState("")
  const connect = useMutation({ mutationFn: () => gyoza.changeWorkspace("connect", url.trim()), onSuccess: onDone })
  return (
    <div className="flex flex-col gap-3 rounded-xl border p-4 text-sm">
      <p className="text-muted-foreground">
        A team shares one private git repo. To start one, make an empty private repo and invite your teammates to it. To join one, ask for its address. Then paste it here.
      </p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim() && !connect.isPending) connect.mutate() }}>
        <Input aria-label="Address of the team's repo" placeholder="https://github.com/your-team/gyoza.git" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button type="submit" disabled={!url.trim() || connect.isPending}>{connect.isPending ? "Connecting…" : "Connect"}</Button>
      </form>
      {connect.isError && <Failed text={String(connect.error).replace(/^Error: /, "")} />}
      <p className="text-muted-foreground">They will see your name, the email or login learning uses, who is in your teams, what you have under Organization and your teams in Knowledge, and the chats you share. Nothing else.</p>
    </div>
  )
}

export function WorkspaceSection() {
  const queries = useQueryClient()
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, refetchInterval: 15_000 })
  const refresh = () => queries.invalidateQueries({ queryKey: ["workspace"] })
  const change = useMutation({ mutationFn: (args: string[]) => gyoza.changeWorkspace(...args), onSettled: refresh })
  const ws = workspace.data

  if (workspace.isPending) return <Loading rows={5} />
  if (!ws) return <Failed text="Could not load the workspace." retry={() => workspace.refetch()} />

  return (
    <>
      {change.isError && <Failed text={String(change.error).replace(/^Error: /, "")} />}
      <Section title="Team">
        {ws.space ? (
          <>
            <Rows>
              {ws.members.map((m) => (
                <Row key={`${m.name}${m.joined}`} title={<>{m.name} {m.you && <Badge variant="secondary">You</Badge>}</>}
                  about={`${m.role === "owner" ? "Owner" : "Member"}${m.joined ? ` · joined ${past(m.joined)}` : ""}`} />
              ))}
              <Row title="Invite someone" about="Give them access to this repo, then send them its address. They paste it here in their own Gyoza."><CopyButton text={ws.space} /></Row>
              <Row title={<span className="font-mono text-xs break-all">{ws.space}</span>} about={ws.synced ? `Last synced ${past(ws.synced)}` : "Not synced yet"}>
                <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate(["sync"])}>{change.isPending ? "Syncing…" : "Sync now"}</Button>
                <Confirm label="Leave" title="Leave this team?" about="This computer stops sharing and receiving. What was already shared stays in the repo." onYes={() => change.mutate(["leave"])} />
              </Row>
            </Rows>
            <p className="text-sm text-muted-foreground">Whoever can open the repo is in the team. To remove someone, take away their access there.</p>
          </>
        ) : <Connect onDone={refresh} />}
      </Section>
      <Section title="Names">
        <Rows>
          <Row title="Workspace"><Name label="Workspace name" value={ws.name} onSave={(v) => change.mutate(["rename", v])} /></Row>
          <Row title="You" about="How teammates see you."><Name label="Your name" value={ws.me.name} onSave={(v) => change.mutate(["me", v])} /></Row>
        </Rows>
      </Section>
    </>
  )
}
