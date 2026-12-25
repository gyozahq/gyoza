import { useMutation, useQuery } from "@tanstack/react-query"
import { ChevronRightIcon } from "lucide-react"

import { useLimits, usePlans } from "@/app/data"
import { Mark, ToolLogo } from "@/app/marks"
import { Rows, Section } from "@/app/page"
import googledrive from "@/app/settings/logos/googledrive.svg"
import nodedotjs from "@/app/settings/logos/nodedotjs.svg"
import notion from "@/app/settings/logos/notion.svg"
import slack from "@/app/settings/logos/slack.svg"
import vercel from "@/app/settings/logos/vercel.svg"
import { Command, Failed, Loading, past, Row } from "@/app/settings/parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { clock, gyoza, type Connector, type ConnectorState, type Plan, type Tool } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const TOOLS: Record<Tool, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok Build" }
const LOGOS: Record<string, string> = { notion, slack, vercel, "google-drive": googledrive, node_repl: nodedotjs }

function Logo({ name }: { name: string }) {
  if (name === "gyoza-team") return <Mark className="w-5" />
  if (name === "claude-docs") return <ToolLogo tool="claude" />
  if (name === "codex_app") return <ToolLogo tool="codex" />
  if (LOGOS[name]) {
    const mask = `url("${LOGOS[name]}") center / contain no-repeat`
    return <span aria-hidden className="size-4 shrink-0 bg-current" style={{ mask, WebkitMask: mask }} />
  }
  return <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded bg-muted text-[10px] font-medium uppercase">{name[0]}</span>
}

function PlanRow({ plan, limit }: { plan: Plan; limit?: number }) {
  return (
    <Row
      title={<><ToolLogo tool={plan.tool} /> {TOOLS[plan.tool]}</>}
      about={plan.signed_in ? (
        <>
          {[plan.plan && plan.plan[0].toUpperCase() + plan.plan.slice(1), plan.models.map((m) => m.name).join(", ")].filter(Boolean).join(" · ")}
          {!!limit && limit * 1000 > Date.now() && <span className="block text-wait">At its limit until {clock(limit)}</span>}
        </>
      ) : <>To sign in, run <Command>{plan.tool === "claude" ? "claude" : `${plan.tool} login`}</Command> in a terminal, then check again.</>}
    >
      <Badge variant="outline" className={plan.signed_in ? "text-good" : "text-wait"}>{plan.signed_in ? "Signed in" : "Not signed in"}</Badge>
    </Row>
  )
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

/** The next thing to do for one connector in one tool. */
function Step({ tool, name, state }: { tool: Tool; name: string; state?: ConnectorState }) {
  if (state === "on") return <span>Works. Nothing to do.</span>
  if (tool === "claude") {
    if (state === "sign-in") return <span>In Claude Code type <Command>/mcp</Command>, choose {name} and sign in.</span>
    if (state === "off") return <span>Not connecting. In Claude Code type <Command>/mcp</Command> and choose {name} to see why.</span>
    return <span>Add it with <Command>{`claude mcp add ${name} <address or command>`}</Command></span>
  }
  if (state === "sign-in") return <span>Run <Command>{`codex mcp login ${name}`}</Command></span>
  if (state === "off") return <span>Turned off. Set <Command>enabled = true</Command> under <Command>{`[mcp_servers.${name}]`}</Command> in <Command>~/.codex/config.toml</Command></span>
  return <span>Add it with <Command>{`codex mcp add ${name} --url <address>`}</Command></span>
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
        {(["claude", "codex"] as const).map((tool) => (
          <div key={tool} className="flex gap-3">
            <span className="w-24 shrink-0 text-foreground">{TOOLS[tool]}</span>
            <Step tool={tool} name={connector.name} state={connector[tool]} />
          </div>
        ))}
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

  return (
    <>
      <Section title="Plans" action={<CheckAgain busy={plans.isFetching} onClick={() => plans.refetch()} />}>
        {plans.isPending && <Loading />}
        {plans.isError && <Failed text="Could not check your plans." retry={() => plans.refetch()} />}
        {plans.data && (
          <Rows>
            {plans.data.map((p) => <PlanRow key={p.tool} plan={p} limit={limits.data?.[p.tool]?.resets} />)}
            <CloudRow />
          </Rows>
        )}
        <p className="text-sm text-muted-foreground">Gyoza runs each tool on your own login and never sees it.</p>
      </Section>
      <Section title="Connectors" action={<CheckAgain busy={connectors.isFetching} onClick={() => connectors.refetch()} />}>
        {connectors.isPending && <><p className="text-sm text-muted-foreground">Asking Claude Code and Codex. This can take a minute.</p><Loading rows={4} /></>}
        {connectors.isError && <Failed text="Could not list your connectors." retry={() => connectors.refetch()} />}
        {connectors.data?.length === 0 && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>No connectors yet</EmptyTitle>
              <EmptyDescription>Add one with <Command>claude mcp add</Command> or <Command>codex mcp add</Command>, then check again.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {!!connectors.data?.length && (
          <>
            <Rows>{connectors.data.map((c) => <ConnectorRow key={c.name} connector={c} />)}</Rows>
            <p className="text-sm text-muted-foreground">Open a row for the step to connect it. Grok Bot keeps its other connectors in its own cloud, so they are not listed.</p>
          </>
        )}
      </Section>
    </>
  )
}
