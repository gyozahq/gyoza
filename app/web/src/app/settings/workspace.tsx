import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { Rows, Section } from "@/app/page"
import { Confirm, CopyButton, Failed, Loading, past, Pick, Row } from "@/app/settings/parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { gyoza } from "@/lib/gyoza"

const CHATS = [{ value: "private", label: "Only me" }, { value: "workspace", label: "Everyone in the workspace" }]
const ASK = [{ value: "ask", label: "Ask me each time" }, { value: "workspace", label: "Share with the workspace" }, { value: "private", label: "Keep to me" }]
const SHARING = [
  ["chats", "Chats", "Who sees a chat when you start it. You can share any chat later.", CHATS],
  ["skills", "Skills", "Ways of working that Gyoza suggests sharing.", ASK],
  ["knowledge", "Knowledge", "What Gyoza learns about your work.", ASK],
] as const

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

export function WorkspaceSection() {
  const queries = useQueryClient()
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace })
  const change = useMutation({
    mutationFn: (args: string[]) => gyoza.changeWorkspace(...args),
    onSettled: () => queries.invalidateQueries({ queryKey: ["workspace"] }),
  })
  const ws = workspace.data

  if (workspace.isPending) return <Loading rows={5} />
  if (!ws) return <Failed text="Could not load the workspace." retry={() => workspace.refetch()} />

  return (
    <>
      {ws.local_only && <p className="text-sm text-muted-foreground">Your workspace lives on this Mac. Teammates can't join or see anything yet.</p>}
      {change.isError && <Failed text="That change did not save." />}
      <Section title="Names">
        <Rows>
          <Row title="Workspace"><Name label="Workspace name" value={ws.name} onSave={(v) => change.mutate(["rename", v])} /></Row>
          <Row title="You" about="How teammates see you."><Name label="Your name" value={ws.me.name} onSave={(v) => change.mutate(["me", v])} /></Row>
        </Rows>
      </Section>
      <Section title="Members">
        <Rows>
          {ws.members.map((m) => (
            <Row key={m.name} title={<>{m.name} {m.you && <Badge variant="secondary">You</Badge>}</>}
              about={`${m.role === "owner" ? "Owner" : "Member"}${m.joined ? ` · joined ${past(m.joined)}` : ""}`}>
              {!m.you && m.role !== "owner" && (
                <Confirm label="Remove" title={`Remove ${m.name}?`} about="They leave the workspace." onYes={() => change.mutate(["remove", m.name])} />
              )}
            </Row>
          ))}
        </Rows>
      </Section>
      <Section title="Invites" action={<Button size="sm" disabled={change.isPending} onClick={() => change.mutate(["invite"])}>New invite link</Button>}>
        {ws.invites.length === 0 ? <p className="text-sm text-muted-foreground">No invite links. Make one to send to a teammate.</p> : (
          <Rows>
            {ws.invites.map((v) => (
              <Row key={v.code} title={<span className="font-mono text-xs select-all">gyoza://join/{v.code}</span>} about={`Made ${past(v.created)}`}>
                <CopyButton text={`gyoza://join/${v.code}`} />
                <Confirm label="Revoke" title="Revoke this link?" about="Nobody can use it after this." onYes={() => change.mutate(["revoke", v.code])} />
              </Row>
            ))}
          </Rows>
        )}
      </Section>
      <Section title="Shared by default">
        <Rows>
          {SHARING.map(([kind, title, about, options]) => (
            <Row key={kind} title={title} about={about}>
              <Pick label={title} value={ws.sharing[kind]} options={[...options]} disabled={change.isPending} onChange={(v) => change.mutate(["sharing", kind, v])} />
            </Row>
          ))}
        </Rows>
      </Section>
    </>
  )
}
