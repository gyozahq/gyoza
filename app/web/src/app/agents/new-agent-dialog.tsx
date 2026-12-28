import { useMutation, useQueryClient } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import { useState } from "react"
import { useNavigate } from "react-router"

import { Failed } from "@/app/agents/details"
import { every } from "@/app/agents/words"
import { useAgents, usePlans, useProjects } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { gyoza, paired, type Template, type Tool } from "@/lib/gyoza"

const TIMES = [15, 30, 60, 180, 360, 1440]

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

/** A name from the project or the first words of the job, not taken by another agent. */
function suggest(goal: string, project: string, taken: string[]) {
  const from = project ? slug(project.split("/").pop()!).slice(0, 30) : slug(goal.trim().split(/\s+/).slice(0, 3).join(" ")).slice(0, 30)
  const base = from ? (project ? `${from}-lead` : from) : "agent"
  let name = base
  for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`
  return name
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  )
}

function Form({ template, onDone }: { template?: Template; onDone?: () => void }) {
  const projects = useProjects()
  const plans = usePlans()
  const agents = useAgents()
  const navigate = useNavigate()
  const queries = useQueryClient()
  const [goal, setGoal] = useState("")
  const [project, setProject] = useState("")
  const [minutes, setMinutes] = useState(template ? 1440 : 60)
  const [picked, setPicked] = useState("")
  const [typed, setTyped] = useState("")

  const models = (plans.data?.filter((p) => p.signed_in && p.tool !== "grok") ?? []).flatMap((p) => [
    ...(p.tool === "codex" ? [{ key: "codex:", label: "Codex's own", tool: p.tool as Tool, model: "" }] : []),
    ...p.models.filter((m) => !m.older).map((m) => ({ key: `${p.tool}:${m.id}`, label: m.name, tool: p.tool, model: m.id })),
  ])
  const model = models.find((m) => m.key === picked) ?? models.find((m) => m.key === "claude:sonnet") ?? models[0]

  const taken = agents.data?.map((a) => a.name) ?? []
  const name = typed || suggest(template?.name ?? goal, project, taken)
  const lead = agents.data?.find((a) => project && a.project === project && a.lead)
  // Making an agent under a name in use would replace that agent.
  const problem = lead ? `${lead.name} already leads this project.` : taken.includes(name) ? "Another agent has this name." : ""
  const ready = !!model && !!agents.data && !problem && !!(goal.trim() || project || template)

  const make = useMutation({
    mutationFn: () => gyoza.newAgent({ name, goal: goal.trim() || template?.about || "", template: template?.path, project, every: minutes, tool: model!.tool, model: model!.model }),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["agents"] })
      onDone?.()
      navigate(`/agent/${encodeURIComponent(name)}`)
    },
  })

  const places = [{ value: "", label: "No project" }, ...(projects.data?.map((p) => ({ value: p.path, label: p.name })) ?? [])]
  const times = TIMES.map((t) => ({ value: t, label: every(t) }))

  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready && !make.isPending) make.mutate() }}>
      {template && (
        <ul className="flex list-disc flex-col gap-1 pl-4 text-muted-foreground">
          {template.jobs.map((j) => <li key={j}>{j}</li>)}
        </ul>
      )}
      {template && <p className="text-xs text-muted-foreground">Made for {template.apps}. Paste in what it should work on, or pick connectors in its settings after it starts.</p>}
      <Field label={template ? "Anything it should know?" : "What should it do?"} hint={template ? "You can leave this empty." : project ? "Leave empty to keep the project's tickets moving." : undefined}>
        <Textarea autoFocus className={template ? "max-h-40 min-h-16" : "max-h-40 min-h-24"} value={goal} onChange={(e) => setGoal(e.target.value)} />
      </Field>
      {!template && <Field label="Project" hint={project ? "It leads this project: it starts, reviews and merges its tickets." : "It works in a folder of its own."}>
        <Select items={places} value={project} onValueChange={(v) => setProject(v ?? "")}>
          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="How often">
          <Select items={times} value={minutes} onValueChange={(v) => v && setMinutes(v)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{times.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label="Model">
          <Select items={models.map((m) => ({ value: m.key, label: m.label }))} value={model?.key ?? ""} onValueChange={(v) => setPicked(v ?? "")}>
            <SelectTrigger className="w-full">{model && <ToolLogo tool={model.tool} />}<SelectValue placeholder="Model" /></SelectTrigger>
            <SelectContent>{models.map((m) => <SelectItem key={m.key} value={m.key}><ToolLogo tool={m.tool} /> {m.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </div>
      <Field label="Name" hint="Small letters, numbers and dashes.">
        <Input value={name} maxLength={41} onChange={(e) => setTyped(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+/, ""))} />
      </Field>
      {problem && <p className="text-wait">{problem}</p>}
      {plans.isSuccess && !models.length && <p className="text-wait">Sign in to Claude Code or Codex first.</p>}
      <Failed what="The agent could not be made." error={make.error || plans.error} />
      <DialogFooter>
        <Button type="submit" disabled={!ready || make.isPending}>{make.isPending ? "Starting…" : "Start agent"}</Button>
      </DialogFooter>
    </form>
  )
}

/** Makes an agent, from nothing or from a template. `children` is what opens it. */
export function NewAgentDialog({ template, open, onOpenChange, children }: {
  template?: Template; open?: boolean; onOpenChange?: (open: boolean) => void; children?: React.ReactElement
}) {
  if (paired) return null
  const trigger = children ?? (open === undefined ? <Button><PlusIcon /> New agent</Button> : null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger && <DialogTrigger render={trigger} />}
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{template?.name ?? "New agent"}</DialogTitle>
          <DialogDescription>{template?.about ?? "It keeps at one job on a schedule, on your own plan."}</DialogDescription>
        </DialogHeader>
        <Form template={template} onDone={() => onOpenChange?.(false)} />
      </DialogContent>
    </Dialog>
  )
}
