import { useQuery } from "@tanstack/react-query"
import { FolderPlusIcon } from "lucide-react"
import { useState } from "react"

import { AddProject } from "@/app/add-project"
import { Composer, type Message } from "@/app/composer"
import { ProjectPicker, AUTO } from "@/app/project-picker"
import { isLoose, useLimits, useNewThread, usePlans, useProjects } from "@/app/data"
import { NeedRow } from "@/app/needs"
import { useNeeds } from "@/app/needs-data"
import { Rows, Section } from "@/app/page"
import { HeldForReset, PlanLimits } from "@/app/plan-limits"
import { PlanRow } from "@/app/settings/plan-row"
import { useUsed } from "@/app/thread-list-data"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"
import { useNow } from "@/lib/now"

/** What waits for a plan's reset, shown only while something does. */
function HeldSection() {
  const held = useQuery({ queryKey: ["later"], queryFn: gyoza.later, refetchInterval: 60_000, retry: false })
  if (!held.data?.length) return null
  return <Section title="Sends at reset"><HeldForReset /></Section>
}

export function HomePage() {
  const projects = useProjects()
  const plans = usePlans()
  const used = useUsed()
  const held = useLimits()
  const now = useNow() / 1000
  const [all, setAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const start = useNewThread()
  const [project, setProject] = useState(AUTO)
  const [picking, setPicking] = useState("")
  const begin = async (m: Message) => {
    if (project !== AUTO) return start(project, m)
    setPicking(m.text)
    const path = await gyoza.pickProject(m.text).catch(() => "")
    start(path, m)
  }

  const lines = useNeeds().map((n) => <NeedRow key={n.key} need={n} />)

  // Reading the plans takes a moment, and which screen comes next depends on them.
  if (plans.isPending) return (
    <div data-page="" className="flex h-full items-center justify-center px-6">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Looking for your plans</p>
    </div>
  )
  if (plans.data && !plans.data.some((p) => p.signed_in || p.models.some((m) => m.id.includes("/")))) return (
    <div data-page="" className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[24vh] flex w-full max-w-2xl flex-col gap-6 pb-12 max-md:mt-6">
        <div className="flex flex-col gap-2 text-center">
          <h1 className="text-4xl font-semibold tracking-tight">Connect a plan to start</h1>
          <p className="text-sm text-muted-foreground">Use a plan you already pay for. You sign in on that company's page, and Gyoza never sees your login.</p>
        </div>
        <Rows>{plans.data.map((p) => <PlanRow key={p.tool} plan={p} />)}</Rows>
      </div>
    </div>
  )
  const signed = new Set((plans.data ?? []).filter((p) => p.signed_in).map((p) => p.tool))
  const limits = (used.data?.limits ?? []).filter((l) => signed.has(l.tool))
  for (const tool of signed) {
    const hit = held.data?.[tool]
    if (hit && !limits.some((l) => l.tool === tool)) limits.push({ tool, minutes: 0, used: null, resets: hit.resets, seen: now })
  }
  return (
    <div data-page="" className="flex h-full flex-col overflow-y-auto px-6 scrollbar-thin">
      <div className="absolute inset-x-0 top-0 h-8" data-tauri-drag-region />
      <div className="mx-auto mt-[24vh] flex w-full max-w-2xl flex-col gap-8 pb-12 max-md:mt-6">
        <div className="flex flex-col gap-5">
          <h1 className="text-center text-4xl font-semibold tracking-tight">What should we work on?</h1>
          {picking ? (
            <div className="flex flex-col gap-4">
              <p className="max-w-[85%] self-end rounded-2xl bg-muted px-3.5 py-2 text-sm whitespace-pre-wrap">{picking}</p>
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Finding the right project</p>
            </div>
          ) : (
            <Composer placeholder="Ask anything, or say what to do" folder={project === AUTO ? "" : project} onSend={(m) => void begin(m)}>
              <ProjectPicker value={project} onPick={setProject} onAdd={() => setAdding(true)} />
            </Composer>
          )}
          {projects.data?.every((p) => isLoose(p.path)) && (
            <Button variant="outline" size="sm" className="self-center" onClick={() => setAdding(true)}><FolderPlusIcon /> Add a folder to start</Button>
          )}
          {projects.isError && <p className="text-sm text-destructive">Gyoza could not read your projects.</p>}
          <AddProject open={adding} onOpenChange={setAdding} />
        </div>

        {!!limits.length && (
          <Section title="Plan limits">
            <PlanLimits limits={limits} seen={false} />
          </Section>
        )}
        <HeldSection />

        {lines.length > 0 && (
          <Section title="Needs you" action={lines.length > 3 && (
            <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setAll(!all)}>{all ? "Show fewer" : `${lines.length - 3} more`}</Button>
          )}>
            <Rows>{all ? lines : lines.slice(0, 3)}</Rows>
          </Section>
        )}
      </div>
    </div>
  )
}
