import { useIsMutating, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon, PauseIcon, PlayIcon } from "lucide-react"
import { useState } from "react"
import { Link, useParams } from "react-router"

import { Details, Failed, Raw } from "@/app/agents/details"
import { Settings } from "@/app/agents/settings"
import { Said, Timeline } from "@/app/agents/timeline"
import { status, when } from "@/app/agents/words"
import { projectPath } from "@/app/data"
import { AgentMark } from "@/app/marks"
import { Page, Section } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { runsWhen, turnsRun } from "@/lib/agents"
import { gyoza, type Agent } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

function View({ agent: a }: { agent: Agent }) {
  const queries = useQueryClient()
  const [text, setText] = useState("")
  const refresh = () => queries.invalidateQueries({ queryKey: ["agents"] })

  // Turns are keyed by agent, so one started here still shows after leaving the page and coming back.
  const run = useMutation({ mutationKey: ["agent-turn", a.name], mutationFn: () => gyoza.agentTurn(a.name), onSettled: refresh })
  const say = useMutation({ mutationKey: ["agent-say", a.name], mutationFn: (message: string) => gyoza.agentSay(a.name, message), onSettled: refresh })
  const pause = useMutation({ mutationFn: () => gyoza.agentPause(a.name, !a.paused), onSettled: refresh })
  const asked = useIsMutating({ mutationKey: ["agent-turn", a.name] }) > 0
  const sending = useMutationState({
    filters: { mutationKey: ["agent-say", a.name], status: "pending" },
    select: (m) => ({ text: m.state.variables as string, since: m.state.submittedAt }),
  })
  // Shown until the message turns up in the agent's own history.
  const unlogged = sending.filter((s) => !a.log.some((r) => r.kind === "person" && r.text === s.text && r.at * 1000 >= s.since - 5000))

  const busy = !!a.doing || asked || sending.length > 0
  const now = status(busy && !a.doing ? { ...a, doing: "Working" } : a)

  const send = () => {
    if (!text.trim()) return
    // A message that fails to send goes back into the box.
    say.mutate(text.trim(), { onError: (_, message) => setText((typed) => typed || message) })
    setText("")
  }

  return (
    <Page title={a.name} about={a.goal}
      action={
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" disabled={pause.isPending} onClick={() => pause.mutate()}>
            {a.paused ? <><PlayIcon /> Resume</> : <><PauseIcon /> Pause</>}
          </Button>
          <Button disabled={busy} onClick={() => run.mutate()}>{busy ? <><Spinner /> Working</> : "Run now"}</Button>
        </div>
      }>
      <div className="-mt-3 flex items-start gap-3">
        <AgentMark name={a.name} busy={busy} off={a.paused || now.tone === "wait"} className="w-12" />
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <p className={cn("font-medium", now.tone === "busy" && "text-live", now.tone === "wait" && "text-wait")}>
            {now.text}<span className="font-normal text-muted-foreground"> · {runsWhen(a)}</span>
          </p>
          <p className="text-muted-foreground">
            {a.good ? `Last turn that worked: ${when(a.good)}. ` : "No turn has worked yet. "}
            {turnsRun(a.closed)}
            {a.project && <> {a.lead ? "Leads" : "Works in"} <Link className="underline underline-offset-4 hover:text-foreground" to={projectPath(a.project)}>{a.project.split("/").pop()}</Link>.</>}
          </p>
          {a.error && !busy && <Details><Raw text={a.error} /></Details>}
          <Failed what="The turn could not be run." error={run.error} />
          <Failed what={a.paused ? "It could not be resumed." : "It could not be paused."} error={pause.error} />
        </div>
      </div>

      <Section title="History">
        {a.log.length === 0 && !unlogged.length ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>Nothing yet</EmptyTitle>
              <EmptyDescription>Send it a message, or press Run now.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-col gap-6">
            <Timeline agent={a} />
            {unlogged.map((s) => <Said key={s.since} text={s.text} />)}
          </div>
        )}
      </Section>

      <Settings agent={a} />

      <div className="sticky bottom-0 -mb-16 flex flex-col gap-2 pt-2 pb-5">
        <Failed what="Your message may not have reached it." error={say.error} />
        <InputGroup className="glass-thick rounded-3xl opacity-100!">
          <InputGroupTextarea className="max-h-40 min-h-12 px-4 pt-3.5" placeholder={`Message ${a.name}`} aria-label={`Message ${a.name}`} value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              send()
            }} />
          <InputGroupAddon align="block-end" className="px-2.5 pb-2.5">
            {busy && <span className="text-xs font-normal">It reads new messages on its next turn.</span>}
            <InputGroupButton size="icon-sm" variant="secondary" className="ml-auto rounded-full" disabled={!text.trim()} onClick={send} aria-label="Send">
              <ArrowUpIcon />
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </Page>
  )
}

export function AgentPage({ agentName }: { agentName?: string }) {
  const params = useParams()
  const name = agentName ?? params.name!
  // Checks more often while the agent is working, so its history fills in.
  const sending = useIsMutating({ mutationKey: ["agent-say", name] }) + useIsMutating({ mutationKey: ["agent-turn", name] })
  const agents = useQuery({
    queryKey: ["agents"], queryFn: gyoza.agents,
    refetchInterval: (q) => (sending || q.state.data?.find((a) => a.name === name)?.doing ? 3_000 : 15_000),
  })
  const agent = agents.data?.find((a) => a.name === name)
  if (agent) return <View key={name} agent={agent} />
  return (
    <Page title={name}>
      {agents.isPending && <div className="flex flex-col gap-3"><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>}
      <Failed what="The agent could not be read." error={agents.error} />
      {agents.data && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No agent by that name</EmptyTitle>
            <EmptyDescription><Link to="/agents">See your agents</Link> or start a new one there.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Page>
  )
}
