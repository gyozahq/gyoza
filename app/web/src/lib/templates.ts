import type { Agent, Plan, Project, Tool, TriggerAction } from "./gyoza.ts"

export const SOURCES = ["built-in", "team", "community"] as const
export type TemplateSource = typeof SOURCES[number]
export type TemplateTrigger = "interval" | "daily" | "ci" | "webhook"
export type TemplateSettings = {
  name: string; goal: string; every: number; trigger: TemplateTrigger; at: string; action: TriggerAction
}
export type Template = TemplateSettings & {
  id: string; source: TemplateSource; about: string; category: string; uses: string[]; cost: string
  instructions: string; skills?: Record<string, string>; project: boolean; by: string; mine?: boolean
}
export type TemplateCatalog = { templates: Template[]; connected?: boolean }
export type TemplateInstall = TemplateSettings & { project: string; tool: Tool; model: string; run: boolean }

export const SOURCE_LABEL: Record<TemplateSource, string> = { "built-in": "Built in", team: "Team", community: "Community" }
export const TRIGGER_LABEL: Record<TemplateTrigger, string> = {
  interval: "On an interval", daily: "Daily at a time", ci: "On CI failure", webhook: "On a webhook",
}

export function intervalLabel(minutes: number) {
  if (minutes % 10080 === 0) return minutes === 10080 ? "Weekly" : `Every ${minutes / 10080} weeks`
  if (minutes % 1440 === 0) return minutes === 1440 ? "Daily" : `Every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? "Hourly" : `Every ${minutes / 60} hours`
  return `Every ${minutes} minutes`
}

export function triggerLabel(t: TemplateSettings) {
  if (t.trigger === "interval") return intervalLabel(t.every)
  const label = t.trigger === "daily" ? `Daily at ${t.at}` : TRIGGER_LABEL[t.trigger]
  return t.action === "ticket" ? `${label} · Files a ticket` : label
}

export function matchingTemplates(rows: Template[], source: TemplateSource, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/)
  return rows.filter((t) => t.source === source && words.every((word) =>
    [t.name, t.about, t.goal, t.category, t.by, triggerLabel(t), ...t.uses].join(" ").toLowerCase().includes(word)))
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
export function templateName(template: Template, agents: Pick<Agent, "name">[]) {
  const base = slug(template.name).slice(0, 34).replace(/-+$/, "") || "automation"
  const used = new Set(agents.map((a) => a.name))
  let name = base
  for (let n = 2; used.has(name); n++) name = `${base}-${n}`
  return name
}

export function templateProject(projects: Pick<Project, "path">[], preferred: string) {
  return projects.some((p) => p.path === preferred) ? preferred : projects.length === 1 ? projects[0].path : ""
}

export function templateModels(plans: Pick<Plan, "tool" | "signed_in" | "models">[]) {
  return plans.filter((p) => p.signed_in).flatMap((p) => {
    const models = p.models.filter((m) => !m.older).map((m) => ({ key: `${p.tool}:${m.id}`, label: m.name, tool: p.tool, model: m.id }))
    if (!models.some((m) => !m.model) && (p.tool !== "claude" || !models.length)) {
      models.unshift({ key: `${p.tool}:`, label: p.tool === "grok" ? "Grok Build default" : p.tool === "codex" ? "Codex default" : "Claude default",
        tool: p.tool, model: "" })
    }
    return models
  })
}

export function templateProblem(t: Template, config: TemplateSettings, project: string, taken: boolean) {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(config.name)) return "Use lowercase letters, digits and dashes for the name."
  if (taken) return "Another agent has this name."
  if (!config.goal.trim()) return "Enter a goal for the agent."
  if (config.trigger === "daily" && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(config.at)) return "Enter a valid daily time."
  if (!project && (t.project || config.trigger === "ci" || config.action === "ticket")) return "Choose a project."
  return ""
}
