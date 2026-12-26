import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronRightIcon } from "lucide-react"
import { Fragment, useState } from "react"

import { useLimits, usePlans } from "@/app/data"
import { Mark, ToolLogo } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import googledrive from "@/app/settings/logos/googledrive.svg"
import nodedotjs from "@/app/settings/logos/nodedotjs.svg"
import notion from "@/app/settings/logos/notion.svg"
import slack from "@/app/settings/logos/slack.svg"
import vercel from "@/app/settings/logos/vercel.svg"
import { Accounts } from "@/app/settings/accounts"
import { PlanRow, TOOLS } from "@/app/settings/plan-row"
import { CustomProviders } from "@/app/settings/providers"
import { Confirm, Failed, Loading, past, Row } from "@/app/settings/parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { gyoza, type Connector } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const LOGOS: Record<string, string> = { notion, slack, vercel, "google-drive": googledrive, node_repl: nodedotjs }

function Logo({ name }: { name: string }) {
  if (name === "gyoza-team") return <Mark className="w-5" />
  if (name === "claude-docs") return <ToolLogo tool="claude" />
  if (name === "codex_app") return <ToolLogo tool="codex" />
  if (LOGOS[name]) {
    const mask = `url("${LOGOS[name]}") center / contain no-repeat`
    return <span aria-hidden className="size-4 shrink-0 bg-current" style={{ mask, WebkitMask: mask }} />
  }
  return <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded bg-muted text-[0.625rem] font-medium uppercase">{name[0]}</span>
}

/** Grok Bot runs in the cloud and joins through one link that holds its key. */
function CloudRow() {
  const team = useQuery({ queryKey: ["team"], queryFn: gyoza.team })
  const cloud = team.data?.find((m) => m.where === "cloud")
  const link = useMutation({
    mutationFn: async () => {
      const url = await gyoza.teamLink(cloud?.name ?? "grok")
      return { url, copied: await navigator.clipboard.writeText(url).then(() => true, () => false) }
    },
  })
  return (
    <div role="listitem">
      <Row
        title={<><Logo name="grok" /> Grok Bot</>}
        about={<>{cloud?.seen ? `Cloud agent, last here ${past(cloud.seen)}.` : "Not connected yet."} In Grok Bot: Connect apps, Add a custom connector, Remote HTTPS, then paste the link. The link holds a key, so paste it nowhere else.</>}
      >
        <Button variant="outline" size="sm" disabled={link.isPending || team.isPending} onClick={() => link.mutate()}>
          {link.data?.copied ? "Copied" : "Copy connect link"}
        </Button>
      </Row>
      {link.data && !link.data.copied && <div className="px-3 pb-3"><Input readOnly value={link.data.url} aria-label="Connect link" onFocus={(e) => e.target.select()} /></div>}
      {link.isError && <div className="px-3 pb-3"><Failed text="Could not make the link here. Open Settings in the desktop app." /></div>}
    </div>
  )
}

const failText = (error: unknown) => {
  const text = String(error).replace(/^Error: /, "")
  return /authorization|bearer |api[_-]?key|token|secret|password/i.test(text) ? "That did not work." : text
}

function AddConnector({ open, onOpen }: { open: boolean; onOpen: (open: boolean) => void }) {
  const queries = useQueryClient()
  const [name, setName] = useState("")
  const [target, setTarget] = useState("")
  const [claude, setClaude] = useState(true)
  const [codex, setCodex] = useState(true)
  const tools = claude && codex ? "both" : claude ? "claude" : "codex"
  const add = useMutation({
    mutationFn: () => gyoza.addConnector(name.trim(), target.trim(), tools),
    onSuccess: () => {
      setName(""); setTarget(""); onOpen(false)
      void queries.refetchQueries({ queryKey: ["connectors"] })
    },
  })
  const ready = !!name.trim() && !!target.trim() && (claude || codex) && !add.isPending
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) add.reset(); onOpen(next) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a connector</DialogTitle>
          <DialogDescription>Claude Code and Codex keep their own lists. A web address or a command is enough. Sign in after, if it asks.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready) add.mutate() }}>
          <label className="flex flex-col gap-1.5 text-sm">Name<Input value={name} onChange={(e) => { setName(e.target.value); add.reset() }} autoFocus /></label>
          <label className="flex flex-col gap-1.5 text-sm">Address or command<Input value={target} onChange={(e) => { setTarget(e.target.value); add.reset() }} placeholder="https://… or a command" /></label>
          <div className="flex items-center justify-between text-sm"><span>Claude Code</span><Switch aria-label="Add to Claude Code" checked={claude} onCheckedChange={setClaude} /></div>
          <div className="flex items-center justify-between text-sm"><span>Codex</span><Switch aria-label="Add to Codex" checked={codex} onCheckedChange={setCodex} /></div>
          {add.isError && <p role="alert" className="text-xs text-destructive">{failText(add.error)}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={!ready}>{add.isPending && <Spinner />} Add</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ToolActions({ tool, connector }: { tool: "claude" | "codex"; connector: Connector }) {
  const queries = useQueryClient()
  const state = connector[tool]
  const cli = (tool === "claude" ? connector.claude_name : connector.codex_name) || connector.name
  const refresh = () => queries.refetchQueries({ queryKey: ["connectors"] })
  const signIn = useMutation({ mutationFn: () => gyoza.loginConnector(tool, cli), onSuccess: refresh })
  const toggle = useMutation({ mutationFn: (on: boolean) => gyoza.setConnector(cli, tool, on), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => gyoza.removeConnector(cli, tool), onSuccess: refresh })
  const error = signIn.error || toggle.error || remove.error
  if (!state) {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="w-24 shrink-0 text-foreground">{TOOLS[tool]}</span>
          <span className="text-muted-foreground">Not added.</span>
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-24 shrink-0 text-foreground">{TOOLS[tool]}</span>
        {state === "sign-in" && (
          <Button variant="outline" size="sm" disabled={signIn.isPending} onClick={() => signIn.mutate()}>
            {signIn.isPending && <Spinner />} Sign in
          </Button>
        )}
        {state === "failed" && <span className="text-xs text-destructive">Not connecting.</span>}
        {signIn.isPending && <span className="text-xs text-muted-foreground">Finish signing in in your browser.</span>}
        <Switch aria-label={`${TOOLS[tool]} ${connector.name}`} checked={state !== "off"} disabled={toggle.isPending}
          onCheckedChange={(on) => toggle.mutate(on)} />
        <Confirm label="Remove" title={`Remove ${connector.name} from ${TOOLS[tool]}?`} about="The tool drops this connector. You can add it again later."
          onYes={() => remove.mutate()} />
      </div>
      {error && <p role="alert" className="pl-24 text-xs text-destructive">{failText(error)}</p>}
    </div>
  )
}

function ConnectorRow({ connector }: { connector: Connector }) {
  const here = ([["claude", "Claude Code"], ["codex", "Codex"], ["cloud", "Grok Bot"]] as const).filter(([key]) => connector[key])
  return (
    <Collapsible role="listitem">
      <CollapsibleTrigger className="group flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted">
        <Logo name={connector.name} />
        <span className="min-w-0 flex-1 truncate font-medium">{connector.name}</span>
        {here.map(([key, label]) => (
          <Badge key={key} variant="outline" className={cn(connector[key] !== "on" && "text-wait")}>
            {label}{connector[key] === "sign-in" ? ": sign in" : connector[key] === "off" ? ": off" : ""}
          </Badge>
        ))}
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 px-3 pb-3 pl-9.5 text-sm text-muted-foreground">
        {(["claude", "codex"] as const).map((tool) => <ToolActions key={tool} tool={tool} connector={connector} />)}
        {connector.cloud && <div className="flex gap-3"><span className="w-24 shrink-0 text-foreground">Grok Bot</span><span>Comes with the connect link above.</span></div>}
      </CollapsibleContent>
    </Collapsible>
  )
}

function CheckAgain({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return <Button variant="ghost" size="sm" disabled={busy} onClick={onClick}>{busy && <Spinner />} Check again</Button>
}

export function Connections() {
  const plans = usePlans()
  const limits = useLimits()
  const connectors = useQuery({ queryKey: ["connectors"], queryFn: gyoza.connectors, staleTime: 300_000 })
  const [adding, setAdding] = useState(false)

  return (
    <>
      <Section title="Plans" action={<CheckAgain busy={plans.isFetching} onClick={() => plans.refetch()} />}>
        {plans.isPending && <Loading />}
        {plans.isError && <Failed text="Could not check your plans." retry={() => plans.refetch()} />}
        {plans.data && (
          <Rows>
            {plans.data.map((p) => (
              <Fragment key={p.tool}>
                <PlanRow plan={p} limit={limits.data?.[p.tool]?.resets} />
                {p.tool !== "grok" && p.installed && <Accounts tool={p.tool} />}
              </Fragment>
            ))}
            <CloudRow />
          </Rows>
        )}
        <p className="text-sm text-muted-foreground">You sign in with each company on its own page. Gyoza never sees your login.</p>
      </Section>
      <CustomProviders />
      <Section title="Connectors" action={<div className="flex items-center gap-1"><CheckAgain busy={connectors.isFetching} onClick={() => connectors.refetch()} /><Button size="sm" onClick={() => setAdding(true)}>Add</Button></div>}>
        {(connectors.isPending || (connectors.isFetching && !connectors.data?.length)) && <><p className="text-sm text-muted-foreground">Asking Claude Code and Codex. This can take a minute.</p><Loading rows={4} /></>}
        {connectors.isError && <Failed text="Could not list your connectors." retry={() => connectors.refetch()} />}
        {connectors.data?.length === 0 && !connectors.isFetching && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>No connectors yet</EmptyTitle>
              <EmptyDescription>Add one for Claude Code, Codex, or both. Then check again.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {!!connectors.data?.length && (
          <>
            <Rows>{connectors.data.map((c) => <ConnectorRow key={c.name} connector={c} />)}</Rows>
            <p className="text-sm text-muted-foreground">Open a row to sign in, turn it off or remove it. Grok Bot keeps its other connectors in its own cloud, so they are not listed.</p>
          </>
        )}
      </Section>
      <AddConnector open={adding} onOpen={setAdding} />
    </>
  )
}
