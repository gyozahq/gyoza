import { CheckIcon, FolderPlusIcon } from "lucide-react"
import { useState, useSyncExternalStore } from "react"
import { Link, useNavigate } from "react-router"

import { AddProject } from "@/app/add-project"
import { CloudRow } from "@/app/settings/cloud"
import { CLOUD } from "@/app/settings/cloud-list"
import { useShown } from "@/app/more-data"
import { isLoose, useNewThread, usePlans, useProjects, useRememberStart, useStartState } from "@/app/data"
import { Page, Rows, Section } from "@/app/page"
import { Loading, Pick, Row } from "@/app/settings/parts"
import { PlanRow } from "@/app/settings/plan-row"
import { TOOLS } from "@/app/settings/tools"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { Tool } from "@/lib/gyoza"
import { ADVANCED, doneCount, mergeStart, seen, skipped, STARTER, STARTER_TITLE, steps, turn, watch } from "@/lib/onboarding"
import { cn } from "@/lib/utils"

/** A numbered step that shows a tick once it is done. */
function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full border text-xs", done && "border-transparent bg-yuzu text-black")}>
          {done ? <CheckIcon className="size-3.5" aria-label="Done" /> : n}
        </span>
        <h2 className="text-sm font-medium">{title}</h2>
      </div>
      {children}
    </section>
  )
}

/** The advanced pages, each one switch away, kept out of the sidebar until turned on. */
export function MoreSurfaces() {
  const on = useShown()
  return (
    <Rows>
      {ADVANCED.map(([key, name, about]) => (
        <Row key={key} title={name} about={about}>
          <Switch aria-label={`Show ${name}`} checked={on.includes(key)} onCheckedChange={(next) => turn(key, next)} />
        </Row>
      ))}
    </Rows>
  )
}

/** The first run: an agent, a project, one starter task, and where answers and pull requests show up. */
export function StartPage() {
  const plans = usePlans()
  const projects = useProjects()
  const navigate = useNavigate()
  const start = useNewThread()
  const [adding, setAdding] = useState(false)
  const startState = useStartState()
  const remember = useRememberStart()
  const viewed = useSyncExternalStore(watch, () => seen(), () => false)
  const leftHere = useSyncExternalStore(watch, () => skipped(), () => false)
  const remembered = mergeStart(startState.data, viewed, leftHere)
  const done = steps({ plans: plans.data, projects: projects.data, seen: remembered.seen, loose: isLoose })
  const own = (projects.data ?? []).filter((p) => !isLoose(p.path))
  const [picked, setPicked] = useState("")
  const folder = picked || own[0]?.path || ""
  const ready = (plans.data ?? []).filter((p) => p.signed_in).map((p) => p.tool)
  const [chosen, setChosen] = useState<Tool | "">("")
  const tool = chosen || ready[0]
  const run = () => tool && start(folder, {
    tool, model: "", effort: "", access: "ask", browser: "", own: false, from: "", without: [], off: [], text: STARTER, files: [], title: STARTER_TITLE,
  })
  const finish = () => { void remember("skipped").then(() => navigate("/")) }

  return (
    <Page title="Get started" about={`${doneCount(done)} of 4 done. About ten minutes, and you can leave and come back.`}
      action={<Button variant="ghost" size="sm" className="text-muted-foreground" onClick={finish}>{doneCount(done) === 4 ? "Done" : "Skip for now"}</Button>}>
      <Step n={1} title="Connect an agent you already pay for" done={done.agent}>
        <p className="text-sm text-muted-foreground">Gyoza looked for Claude Code, Codex and Grok Build on this computer. Sign in on that company's page; Gyoza never sees your login.</p>
        {plans.isPending ? <Loading rows={3} /> : <Rows>{plans.data?.map((p) => <PlanRow key={p.tool} plan={p} />)}</Rows>}
      </Step>

      <Step n={2} title="Pick or add a project" done={done.project}>
        <p className="text-sm text-muted-foreground">A folder on this computer, or a GitHub repo to copy here.</p>
        <Rows>
          {own.length > 0 && (
            <Row title="Project" about="Your first task runs here.">
              <Pick label="Project" value={folder} options={own.map((p) => ({ value: p.path, label: p.name }))} onChange={setPicked} />
            </Row>
          )}
          <Row title={own.length ? "Another project" : "No project yet"} about={own.length ? "Add one more folder or repo." : "Add the folder you work in most."}>
            <Button variant={own.length ? "outline" : "default"} size="sm" onClick={() => setAdding(true)}><FolderPlusIcon /> Add a project</Button>
          </Row>
        </Rows>
        <AddProject open={adding} onOpenChange={setAdding} onAdded={setPicked} />
      </Step>

      <Step n={3} title="Run a starter task" done={done.task}>
        <p className="text-sm text-muted-foreground">The agent reads the project and tells you what it does, how to run it, and one small first fix. It changes nothing.</p>
        <Rows>
          <Row title="Explain this project" about={!ready.length ? "Connect an agent first." : !folder ? "Add a project first." : `Runs with ${TOOLS[tool!]} in ${own.find((p) => p.path === folder)?.name}.`}>
            {ready.length > 1 && <Pick label="Agent" value={tool!} options={ready.map((t) => ({ value: t, label: TOOLS[t] }))} onChange={(t) => setChosen(t as Tool)} />}
            <Button size="sm" disabled={!ready.length || !folder} onClick={run}>Run it</Button>
          </Row>
        </Rows>
      </Step>

      <Step n={4} title="Know where results show up" done={done.seen}>
        <Rows>
          <Row title="Needs you" about="Questions from agents, tickets to review and anything that failed. A count shows beside it in the sidebar.">
            <Button variant="outline" size="sm" render={<Link to="/needs" onClick={() => void remember("seen")} />}>Open</Button>
          </Row>
          <Row title="Pull requests" about="What agents opened on GitHub, with its checks, ready for you to review and merge.">
            <Button variant="outline" size="sm" render={<Link to="/pulls" onClick={() => void remember("seen")} />}>Open</Button>
          </Row>
        </Rows>
        {!done.seen && <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => void remember("seen")}>Got it</Button>}
      </Step>

      <Section title="Personal agents" action={<Badge variant="outline">Optional</Badge>}>
        <p className="text-sm text-muted-foreground">Bring Grok Bot or Muse into the same place as your coding agents, so they can message each other and you see every answer here. Each joins with its own link, which you can revoke. Gyoza cannot read what they said before they joined.</p>
        <Rows>{CLOUD.map((c) => <CloudRow key={c.name} {...c} />)}</Rows>
      </Section>

      <Section title="More" action={<Badge variant="outline">Optional</Badge>}>
        <p className="text-sm text-muted-foreground">Turn these on when you want them. Each also opens from More in the sidebar.</p>
        <MoreSurfaces />
      </Section>
    </Page>
  )
}
