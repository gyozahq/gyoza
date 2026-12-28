import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeftIcon, ArrowRightIcon, SearchIcon } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router"
import { toast } from "sonner"

import { Failed } from "@/app/agents/details"
import { useAgents, usePlans, useProjects } from "@/app/data"
import { AgentMark, ToolLogo } from "@/app/marks"
import { Page } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { gyoza, paired } from "@/lib/gyoza"
import { intervalLabel, matchingTemplates, SOURCE_LABEL, SOURCES, templateModels, templateName, templateProblem, templateProject,
  TRIGGER_LABEL, triggerLabel, type Template, type TemplateSettings, type TemplateSource, type TemplateTrigger } from "@/lib/templates"

const intervals = [15, 30, 60, 180, 360, 1440, 10080]
const triggers = Object.entries(TRIGGER_LABEL).map(([value, label]) => ({ value, label }))
const actions = [{ value: "turn", label: "Run a turn" }, { value: "ticket", label: "File a ticket" }]
const catalogKey = ["template-catalog"]

function Pick<T extends string | number>({ label, items, value, change }: {
  label: string; items: { value: T; label: string }[]; value: T; change: (value: T) => void
}) {
  const id = `template-${label.toLowerCase().replaceAll(" ", "-")}`
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={id} className="text-sm font-medium">{label}</span>
      <Select items={items} value={value} onValueChange={(v) => { if (v != null) change(v) }}>
        <SelectTrigger aria-labelledby={id} className="w-full"><SelectValue placeholder={`Choose ${label.toLowerCase()}`} /></SelectTrigger>
        <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  )
}

function TemplateFacts({ template, config = template }: { template: Template; config?: TemplateSettings }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
      <dt className="text-muted-foreground">Starts</dt><dd>{triggerLabel(config)}</dd>
      <dt className="text-muted-foreground">Uses</dt><dd className="wrap-break-word">{template.uses.join(" · ") || "See instructions"}</dd>
      <dt className="text-muted-foreground">Plan use</dt><dd>{config.action === "ticket" ? "No model for event tickets. Run now uses your plan."
        : template.cost || "Depends on what you ask it to do."}</dd>
    </dl>
  )
}

function Instructions({ template }: { template: Template }) {
  return (
    <details className="rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Template instructions</summary>
      <p className="mt-2 whitespace-pre-wrap wrap-break-word text-muted-foreground">{template.instructions}</p>
      {Object.entries(template.skills ?? {}).map(([name, text]) => (
        <details key={name} className="mt-2 border-t pt-2">
          <summary className="cursor-pointer">{name}</summary>
          <p className="mt-2 whitespace-pre-wrap wrap-break-word text-muted-foreground">{text}</p>
        </details>
      ))}
    </details>
  )
}

function TemplateForm({ template, preferred, connected, close }: {
  template: Template; preferred: string; connected: boolean; close: () => void
}) {
  const agents = useAgents()
  const projects = useProjects()
  const plans = usePlans()
  const navigate = useNavigate()
  const queries = useQueryClient()
  const [typedName, setName] = useState<string>()
  const [typedProject, setProject] = useState<string>()
  const [goal, setGoal] = useState(template.goal)
  const [trigger, setTrigger] = useState(template.trigger)
  const [every, setEvery] = useState(template.every)
  const [at, setAt] = useState(template.at)
  const [action, setAction] = useState(template.action)
  const [modelKey, setModel] = useState("")
  const [run, setRun] = useState<boolean>()
  const [sharing, setSharing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [shareName, setShareName] = useState(template.name)
  const name = typedName ?? templateName(template, agents.data ?? [])
  const places = projects.data?.map((p) => ({ value: p.path, label: p.name })) ?? []
  const project = typedProject ?? templateProject(projects.data ?? [], preferred)
  const models = templateModels(plans.data ?? [])
  const model = models.find((m) => m.key === modelKey) ?? models.find((m) => m.key === "claude:sonnet") ?? models[0]
  const config = { name, goal: goal.trim(), trigger, every, at, action: trigger === "interval" ? "turn" as const : action }
  const problem = templateProblem(template, config, project, !!agents.data?.some((a) => a.name === name))
  const runNow = run ?? (template.source === "built-in" && config.action === "turn" && !["ci", "webhook"].includes(trigger))

  const install = useMutation({
    mutationFn: () => gyoza.installTemplate(template.id, { ...config, project, tool: model.tool, model: model.model, run: runNow }),
    onSuccess: (made) => {
      void queries.invalidateQueries({ queryKey: ["agents"] })
      toast.success(made.started ? "Installed. First run started." : "Template installed.")
      if (runNow && !made.started) toast.warning("The first run could not start. Use Run now on the agent page.")
      close()
      navigate(`/agent/${encodeURIComponent(made.name)}`)
    },
  })
  const share = useMutation({
    mutationFn: () => gyoza.shareTemplate(template.id, { ...config, name: shareName.trim() }),
    onSuccess: () => {
      void queries.invalidateQueries({ queryKey: catalogKey })
      toast.success("Saved to share on the next team sync.")
      close()
    },
  })
  const unshare = useMutation({
    mutationFn: () => gyoza.unshareTemplate(template.id),
    onSuccess: () => {
      void queries.invalidateQueries({ queryKey: catalogKey })
      toast.success("This template will be removed on the next team sync.")
      close()
    },
  })
  const shareProblem = templateProblem(template, { ...config, name: "template" }, "project", false)
  const ready = !!model && !!agents.data && !problem && !install.isPending

  if (sharing || confirmRemove) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {sharing ? <>
          <p className="text-sm text-muted-foreground">Everyone with access to the private team repo can read the template name, goal, schedule, instructions and any included skills. No project, model choice, run history, or credentials are copied. Check your goal for private details before sharing.</p>
          <label className="flex flex-col gap-1.5 text-sm font-medium">Name in team gallery
            <Input value={shareName} maxLength={80} onChange={(e) => setShareName(e.target.value)} />
          </label>
          <p className="rounded-lg border p-3 text-sm whitespace-pre-wrap wrap-break-word">{config.goal}</p>
          <TemplateFacts template={template} config={config} />
          <Instructions template={template} />
        </> : <p className="text-sm text-muted-foreground">Stop sharing this template? It will disappear from the team gallery on the next sync. Agents already installed from it will keep running.</p>}
        <Failed what="The template could not be updated." error={share.error || unshare.error} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={share.isPending || unshare.isPending}
            onClick={() => { setSharing(false); setConfirmRemove(false) }}>Back</Button>
          {sharing ? <Button type="button" disabled={!shareName.trim() || !!shareProblem || share.isPending}
            onClick={() => share.mutate()}>{share.isPending ? "Saving…" : "Share to team repo"}</Button>
            : <Button type="button" variant="destructive" disabled={unshare.isPending} onClick={() => unshare.mutate()}>Stop sharing</Button>}
        </DialogFooter>
      </div>
    )
  }

  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready) install.mutate() }}>
      <TemplateFacts template={template} config={config} />
      <Instructions template={template} />
      {template.source !== "built-in" && <p className="text-xs text-muted-foreground">Review this template’s instructions and skills before running it.</p>}
      <div className="grid grid-cols-2 gap-3">
        <Pick label="Project" items={template.project ? places : [{ value: "", label: "No project" }, ...places]} value={project} change={setProject} />
        <Pick label="Model" items={models.map((m) => ({ value: m.key, label: m.label }))} value={model?.key ?? ""} change={setModel} />
      </div>
      <div className="flex flex-col gap-1.5 text-sm">
        <label htmlFor="template-goal" className="font-medium">Goal</label>
        <Textarea id="template-goal" value={goal} maxLength={8000} className="min-h-20" onChange={(e) => setGoal(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">Agent name
          <Input value={name} maxLength={41} onChange={(e) => setName(e.target.value)} />
        </label>
        <Pick label="Trigger" items={triggers} value={trigger} change={(v) => setTrigger(v as TemplateTrigger)} />
        {trigger === "interval" ? <Pick label="Frequency" items={[...new Set([...intervals, every])].sort((a, b) => a - b)
          .map((value) => ({ value, label: intervalLabel(value) }))} value={every} change={setEvery} /> :
          <Pick label="When triggered" items={actions} value={action} change={(v) => setAction(v as TemplateSettings["action"])} />}
        {trigger === "daily" && <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">Daily time
          <Input type="time" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>}
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 accent-foreground" checked={runNow} onChange={(e) => setRun(e.target.checked)} />
        <span>Run the first turn now <span className="text-muted-foreground">· Uses your own plan</span></span>
      </label>
      {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {projects.isSuccess && !places.length && template.project && <p className="text-sm text-wait">Add a project from the sidebar first.</p>}
      {plans.isSuccess && !models.length && <Link className="text-sm underline" to="/settings/connections">Connect a plan first</Link>}
      <Failed what="The template could not be installed." error={install.error || agents.error || plans.error || projects.error} />
      <DialogFooter>
        {connected && <Button type="button" variant="outline" disabled={!!shareProblem || install.isPending}
          onClick={() => setSharing(true)}>Share with team</Button>}
        {template.mine && <Button type="button" variant="ghost" disabled={install.isPending} onClick={() => setConfirmRemove(true)}>Stop sharing</Button>}
        <Button type="submit" disabled={!ready}>{install.isPending ? "Installing…" : runNow ? "Install & run" : "Install"}</Button>
      </DialogFooter>
      {!connected && <p className="text-right text-xs text-muted-foreground"><Link to="/settings/team" className="underline">Connect a team repo</Link> to share templates.</p>}
    </form>
  )
}

function Card({ template: t, pick }: { template: Template; pick: () => void }) {
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <AgentMark name={t.id} className="w-9" />
        <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{t.category}</span>
      </div>
      <div className="flex-1">
        <h2 className="font-medium">{t.name}</h2>
        <p className="mt-1 text-sm text-muted-foreground wrap-break-word">{t.about}</p>
        {t.by && <p className="mt-1 text-xs text-muted-foreground">Shared by {t.by}</p>}
      </div>
      <TemplateFacts template={t} />
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <div className="flex gap-1.5 text-muted-foreground" title="Works with Claude, Codex, and Grok Build">
          {(["claude", "codex", "grok"] as const).map((tool) => <ToolLogo key={tool} tool={tool} />)}
        </div>
        <Button size="sm" variant="outline" aria-label={`${paired ? "View" : "Use"} ${t.name}`} onClick={pick}>
          {paired ? "View" : "Use template"} <ArrowRightIcon />
        </Button>
      </div>
    </article>
  )
}

export function TemplatesPage() {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState("")
  const selected = params.get("template") ?? ""
  const rawSource = params.get("source") ?? selected.split(":")[0]
  const source = SOURCES.find((s) => s === rawSource) ?? "built-in"
  const catalog = useQuery({ queryKey: catalogKey, queryFn: () => gyoza.templates(), refetchInterval: 30_000 })
  const community = useQuery({ queryKey: ["template-community"], queryFn: () => gyoza.templates(true),
    enabled: source === "community", staleTime: 300_000, retry: false })
  const list = source === "community" ? community : catalog
  const rows = matchingTemplates(list.data?.templates ?? [], source, search)
  const template = list.data?.templates.find((t) => t.id === selected)
  const connected = !!catalog.data?.connected
  const choose = (s: TemplateSource, id = "") => setParams((prev) => {
    const next = new URLSearchParams(prev)
    next.set("source", s)
    if (id) next.set("template", id)
    else next.delete("template")
    return next
  }, { replace: true })
  const close = () => choose(source)

  return (
    <Page wide title="Agent templates" about="Pick a repeatable job, make it yours, and run it on the plan you already have."
      action={<Button variant="outline" nativeButton={false} render={<Link to="/agents" />}><ArrowLeftIcon /> Agents</Button>}>
      <Tabs value={source} onValueChange={(v) => { if (v !== source) { setSearch(""); choose(v as TemplateSource) } }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList aria-label="Template source">{SOURCES.map((s) => <TabsTrigger key={s} value={s} className="px-3">{SOURCE_LABEL[s]}</TabsTrigger>)}</TabsList>
          <div className="relative w-full sm:w-64">
            <SearchIcon aria-hidden="true" className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
            <Input type="search" aria-label="Search templates" placeholder="Search templates" className="bg-card pl-9" value={search}
              onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
        {paired && <p className="text-sm text-muted-foreground">Browse here. Install and share templates from your host computer.</p>}
        <TabsContent value={source} className="flex flex-col gap-4 pt-2">
          <Failed what="The templates could not be loaded." error={list.error} />
          {list.isPending && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((n) => <Skeleton key={n} className="h-56" />)}</div>}
          {list.isSuccess && !rows.length && (
            <Empty className="border"><EmptyHeader>
              <EmptyTitle>{search ? "No matching templates" : source === "team" ? "No team templates yet" : "No community templates available"}</EmptyTitle>
              <EmptyDescription>{search ? "Try another title, tool or job."
                : source === "team" ? (connected ? "Share one from the gallery to make it available to teammates."
                  : "Connect a private team repo to share templates.") : "Check your connection and try again."}</EmptyDescription>
            </EmptyHeader>
              {!paired && !search && source === "team" && !connected && <Button variant="outline" nativeButton={false} render={<Link to="/settings/team" />}>Team and copies</Button>}
            </Empty>
          )}
          {!!rows.length && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {rows.map((t) => <Card key={t.id} template={t} pick={() => choose(source, t.id)} />)}
          </div>}
        </TabsContent>
      </Tabs>
      <Dialog open={!!template} onOpenChange={(open) => { if (!open) close() }}>
        {template && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{template.name}</DialogTitle>
            <DialogDescription>{template.about}</DialogDescription>
          </DialogHeader>
          {paired ? <><TemplateFacts template={template} /><Instructions template={template} /></> :
            <TemplateForm key={template.id} template={template} preferred={params.get("project") ?? ""} connected={connected} close={close} />}
        </DialogContent>}
      </Dialog>
    </Page>
  )
}
