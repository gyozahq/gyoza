import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronRightIcon, ExternalLinkIcon, FileDiffIcon, SquareArrowOutUpRightIcon, SquareIcon, Undo2Icon } from "lucide-react"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"

import { Diff, parseDiff, type FileDiff, type Note } from "@/app/diff"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { gyoza, type Changes } from "@/lib/gyoza"

const useChanges = (folder: string, busy: boolean) =>
  useQuery({ queryKey: ["changes", folder], queryFn: () => gyoza.changes(folder), refetchInterval: busy ? 2_500 : 15_000 })

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const sentence = (problem: unknown) => String(problem).replace(/^Error: /, "")

/** Opens and closes the panel, and says how many files changed. */
export function ChangesButton({ folder, busy, open, onClick }: { folder: string; busy: boolean; open: boolean; onClick: () => void }) {
  const { data, refetch } = useChanges(folder, busy)
  useEffect(() => {
    if (!busy) void refetch() // one last look when the agent stops
  }, [busy, refetch])
  return (
    <Button variant={open ? "secondary" : "ghost"} size="sm" aria-pressed={open} onClick={onClick}>
      <FileDiffIcon /> Changes
      {!!data?.files.length && <span className="text-muted-foreground tabular-nums">{data.files.length}</span>}
    </Button>
  )
}

type Props = { folder: string; busy: boolean; onAsk: (text: string) => void; tab?: "changes" | "run"; onTab?: (tab: "changes" | "run") => void }

/** The panel beside a thread: what changed in its folder, and running the project. */
export function ThreadPanel(props: Props) {
  const running = useRun(props.folder)?.code === null
  return (
    <Tabs value={props.tab ?? "changes"} onValueChange={(tab) => { if (tab === "changes" || tab === "run") props.onTab?.(tab) }} className="h-full min-h-0 gap-0">
      <div className="flex h-12 shrink-0 items-center px-3" data-tauri-drag-region>
        <TabsList>
          <TabsTrigger value="changes">Changes</TabsTrigger>
          <TabsTrigger value="run">Run{running && <span className="size-1.5 rounded-full bg-live" />}</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="changes" className="min-h-0 overflow-y-auto px-3 pb-6 scrollbar-thin">
        <ChangesTab key={props.folder} {...props} />
      </TabsContent>
      <TabsContent value="run" className="flex min-h-0 flex-col gap-3 px-3 pb-3">
        <RunTab key={props.folder} {...props} />
      </TabsContent>
    </Tabs>
  )
}

// ---------- Changes ----------

const written = new Map<string, Note[]>() // notes not yet sent, kept while the panel is closed
const merged = new Map<string, string>() // copies that were merged away, and into what

function Nothing({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Empty className="flex-none py-10">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

/** A button that asks before it goes ahead. */
function Confirm({ title, about, yes, onYes, children }: { title: string; about: string; yes: string; onYes: () => void; children: React.ReactElement }) {
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={children} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{about}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setOpen(false); onYes() }}>{yes}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Files a merge stopped on, with the next step. */
function Conflicts({ text, files, children }: { text: string; files: string[]; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl border border-wait/50 p-3">
      <p>{text}</p>
      <ul className="font-mono text-xs break-all text-wait">{files.map((f) => <li key={f}>{f}</li>)}</ul>
      {children}
    </div>
  )
}

function ChangesTab({ folder, busy, onAsk }: Props) {
  const { data, error, isPending } = useChanges(folder, busy)
  const diffs = useMemo(() => parseDiff(data?.diff ?? ""), [data?.diff])
  const [notes, setNotes] = useState(() => written.get(folder) ?? [])
  const keep = (next: Note[]) => { written.set(folder, next); setNotes(next) }

  if (isPending) return <div className="flex flex-col gap-2"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div>
  if (!data) return <p className="text-destructive">Could not read the changes. {sentence(error)}</p>
  if (!data.git) {
    return merged.has(folder)
      ? <Nothing title="Merged">The work is now in {merged.get(folder)}, and this thread's copy is removed.</Nothing>
      : <Nothing title="Nothing to compare">This folder is not a git repo.</Nothing>
  }
  const send = () => {
    onAsk("Please address these notes on your changes:\n" + notes.map((n) => `- ${n.file}:${n.line} (\`${n.code.slice(0, 80)}\`): ${n.text}`).join("\n"))
    keep([])
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="truncate text-xs text-muted-foreground">
        {data.branch}{data.files.length > 0 && ` · ${plural(data.files.length, "file")} changed`}
      </p>
      {notes.length > 0 && (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={send}>Send {plural(notes.length, "note")} to the agent</Button>
          <Button size="sm" variant="ghost" onClick={() => keep([])}>Discard</Button>
        </div>
      )}
      <Actions folder={folder} data={data} busy={busy} onAsk={onAsk} />
      {!data.files.length && !data.commits.length && (
        <Nothing title="No changes">{data.base ? `Nothing is different from ${data.base}.` : "Nothing is different from the last commit."} What the agent changes shows here.</Nothing>
      )}
      {data.commits.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
            <ChevronRightIcon className="size-3.5 group-data-panel-open:rotate-90" /> {plural(data.commits.length, "commit")} since {data.base}
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1 pl-5">
            {data.commits.map((c) => <p key={c.id} className="truncate">{c.title}</p>)}
          </CollapsibleContent>
        </Collapsible>
      )}
      {data.files.length > 0 && (
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {data.files.map((f) => (
            <FileRow key={f.path} folder={folder} file={f} diff={diffs.get(f.path)} busy={busy} notes={notes} onNote={(n) => keep([...notes, n])} />
          ))}
        </div>
      )}
      {data.cut && <p className="text-xs text-muted-foreground">The changes are too long to show in full. Open a file to see the rest.</p>}
    </div>
  )
}

function FileRow({ folder, file, diff, busy, notes, onNote }: {
  folder: string
  file: Changes["files"][number]
  diff?: FileDiff
  busy: boolean
  notes: Note[]
  onNote: (n: Note) => void
}) {
  const queries = useQueryClient()
  const [error, setError] = useState("")
  const at = file.path.lastIndexOf("/") + 1
  const isNew = file.status === "??" || file.status === "A"
  const act = async (work: () => Promise<unknown>) => {
    setError("")
    try { await work() } catch (problem) { setError(sentence(problem)) }
    await queries.invalidateQueries({ queryKey: ["changes", folder] })
  }
  return (
    <Collapsible>
      <div className="flex items-center gap-1 pr-1.5">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 py-2 pl-2 text-left" title={file.path}>
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
          <span className="max-w-3/5 shrink-0 truncate">{file.path.slice(at)}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{file.path.slice(0, at)}</span>
          {diff && <span className="shrink-0 text-xs tabular-nums"><span className="text-good">+{diff.added}</span> <span className="text-destructive">−{diff.removed}</span></span>}
        </CollapsibleTrigger>
        {file.status !== "D" && (
          <Button size="icon-xs" variant="ghost" aria-label="Open in your editor" title="Open in your editor" onClick={() => act(() => gyoza.openFile(folder, file.path))}>
            <SquareArrowOutUpRightIcon />
          </Button>
        )}
        {!file.committed && (
          <Confirm
            title={`Undo ${file.path.slice(at)}?`}
            about={isNew ? "This file is new, so it will be deleted." : "It goes back to how it was in the last commit. What changed since is lost."}
            yes="Undo"
            onYes={() => act(() => gyoza.undo(folder, file.path))}
          >
            <Button size="icon-xs" variant="ghost" disabled={busy} aria-label="Undo this file" title="Undo this file"><Undo2Icon /></Button>
          </Confirm>
        )}
      </div>
      {error && <p className="px-3 pb-2 text-destructive">{error}</p>}
      <CollapsibleContent className="border-t">
        {diff
          ? <Diff file={file.path} diff={diff} notes={notes} onNote={onNote} />
          : <p className="px-3 py-2 text-xs text-muted-foreground">Too long to show here.</p>}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The next step for this folder: commit what is pending, then a pull request or merging the copy back. */
function Actions({ folder, data, busy, onAsk }: Props & { data: Changes }) {
  const queries = useQueryClient()
  const [message, setMessage] = useState("")
  const [doing, setDoing] = useState("")
  const [error, setError] = useState("")
  const [note, setNote] = useState("")
  const [url, setUrl] = useState("")
  const [blocked, setBlocked] = useState<{ into: string; files: string[] }>()
  const pending = data.files.some((f) => !f.committed)
  const off = busy || !!doing

  const act = async (name: string, work: () => Promise<void>) => {
    setDoing(name)
    setError("")
    setNote("")
    try { await work() } catch (problem) { setError(sentence(problem)) }
    await queries.invalidateQueries({ queryKey: ["changes", folder] })
    setDoing("")
  }
  const commit = () => act("commit", async () => {
    await gyoza.commit(folder, message.trim())
    setMessage("")
  })
  const latest = () => act("update", async () => {
    const r = await gyoza.update(folder)
    setBlocked(undefined)
    if (!r.conflicts.length) setNote(`Brought in the latest from ${r.from}.`)
  })
  const merge = () => act("merge", async () => {
    const r = await gyoza.merge(folder)
    if (r.conflicts.length) return setBlocked({ into: r.into, files: r.conflicts })
    merged.set(folder, r.into)
    void queries.invalidateQueries({ queryKey: ["projects"] })
  })
  const openPullRequest = () => act("pr", async () => setUrl((await gyoza.pullRequest(folder)).url))
  const resolve = () => onAsk(
    `Bringing ${data.into || "the other branch"} into this branch left conflicts. Please resolve them, keeping what both sides meant, and leave no conflict markers:\n` +
    data.conflicts.map((f) => `- ${f}`).join("\n"),
  )

  return (
    <div className="flex flex-col gap-2">
      {data.conflicts.length > 0 ? (
        <Conflicts text={`Conflicts with ${data.into || "the other branch"}. Resolve them, then commit.`} files={data.conflicts}>
          <Button size="sm" variant="outline" disabled={off} onClick={resolve}>Ask the agent to resolve</Button>
        </Conflicts>
      ) : blocked && (
        <Conflicts text={`Not merged: these files also changed in ${blocked.into}. The project is untouched.`} files={blocked.files}>
          <Button size="sm" variant="outline" disabled={off} onClick={latest}>Bring in the latest from {blocked.into}</Button>
        </Conflicts>
      )}
      {pending || data.conflicts.length > 0 ? (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!off) void commit() }}>
          <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" autoComplete="off" />
          <Button type="submit" disabled={off}>{doing === "commit" && <Spinner />} Commit</Button>
        </form>
      ) : (data.remote || data.copy) && (
        <div className="flex flex-wrap gap-2">
          {data.copy && (
            <Confirm title={`Merge into ${data.into}?`} about="The work goes into the project and this thread's copy is removed." yes="Merge" onYes={merge}>
              <Button size="sm" disabled={off}>{doing === "merge" && <Spinner />} Merge into the project</Button>
            </Confirm>
          )}
          {data.remote && (
            <Button size="sm" variant="outline" disabled={off} onClick={openPullRequest}>
              {doing === "pr" && <Spinner />} Open pull request
            </Button>
          )}
          {data.copy && !blocked && (
            <Button size="sm" variant="ghost" disabled={off} onClick={latest}>{doing === "update" && <Spinner />} Bring in the latest</Button>
          )}
        </div>
      )}
      {url && (
        <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 underline underline-offset-4">
          {url.replace(/^https:\/\/github.com\//, "")} <ExternalLinkIcon className="size-3.5" />
        </a>
      )}
      {note && <p className="text-muted-foreground">{note}</p>}
      {error && <p className="text-destructive">{error}</p>}
    </div>
  )
}

// ---------- Run ----------

type Run = { id: string; cmd: string; output: string[]; code: number | null; ms: number; problem?: string }

// One command per folder. It lives outside the page, so it keeps running while a person looks elsewhere.
const runs = new Map<string, Run>()
const watchers = new Set<() => void>()
const watch = (f: () => void) => { watchers.add(f); return () => void watchers.delete(f) }
const useRun = (folder: string) => useSyncExternalStore(watch, () => runs.get(folder))

const recentRuns = (folder: string): string[] => JSON.parse(localStorage.getItem(`runs:${folder}`) || "[]")

function start(folder: string, cmd: string) {
  localStorage.setItem(`runs:${folder}`, JSON.stringify([cmd, ...recentRuns(folder).filter((x) => x !== cmd)].slice(0, 6)))
  const id = crypto.randomUUID()
  const change = (next: (r: Run) => Partial<Run>) => {
    const now = runs.get(folder)
    if (now?.id !== id) return
    runs.set(folder, { ...now, ...next(now) })
    watchers.forEach((f) => f())
  }
  runs.set(folder, { id, cmd, output: [], code: null, ms: 0 })
  watchers.forEach((f) => f())
  gyoza.exec(id, folder, cmd, (e) => {
    if (e.t === "out") change((r) => ({ output: [...r.output.slice(-799), e.text] }))
    else change(() => ({ code: e.code, ms: e.ms }))
  }).catch((problem) => change(() => ({ code: -1, problem: sentence(problem) })))
}

const took = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`)

function state(run: Run) {
  if (run.code === null) return "running"
  if (run.problem) return "did not run"
  if (run.code === 0) return `done in ${took(run.ms)}`
  return `${run.code < 0 ? "stopped" : "failed"} after ${took(run.ms)}`
}

function RunTab({ folder, busy, onAsk }: Props) {
  const scripts = useQuery({ queryKey: ["scripts", folder], queryFn: () => gyoza.scripts(folder) })
  const run = useRun(folder)
  const running = run?.code === null
  const [cmd, setCmd] = useState("")
  const recent = recentRuns(folder)
  const offered = [...recent.map((x) => ({ name: x, cmd: x })), ...(scripts.data ?? []).filter((x) => !recent.includes(x.cmd))].slice(0, 14)
  const go = (next: string) => { if (next.trim() && !running) start(folder, next.trim()) }
  const report = (r: Run) => {
    const tail = r.output.slice(-120).join("\n").slice(-12_000)
    onAsk(`I ran \`${r.cmd}\` and it ${r.code === 0 ? "finished" : `exited with code ${r.code}`}. Output (last lines):\n\`\`\`\n${tail}\n\`\`\`\n${r.code === 0 ? "" : "Please fix it."}`)
  }
  return (
    <>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); go(cmd) }}>
        <Input data-run-command="" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Any command, e.g. npm test" autoComplete="off" />
        <Button type="submit" disabled={running || !cmd.trim()}>Run</Button>
      </form>
      {scripts.isPending && <Skeleton className="h-7 w-2/3 shrink-0" />}
      {scripts.error && <p className="text-destructive">Could not list the project's scripts. {sentence(scripts.error)}</p>}
      {offered.length > 0 && (
        <div className="flex max-h-28 shrink-0 flex-wrap gap-1.5 overflow-y-auto">
          {offered.map((s) => (
            <Button key={s.cmd} size="xs" variant="outline" title={s.cmd} disabled={running} onClick={() => go(s.cmd)}>
              <span className="max-w-48 truncate">{s.name}</span>
            </Button>
          ))}
        </div>
      )}
      {!run ? (
        scripts.isSuccess && <Nothing title="Nothing running">{offered.length ? "Pick a script or type a command." : "Type a command."} Its output shows here.</Nothing>
      ) : (
        <>
          <div className="flex items-center gap-2">
            {running && <span className="size-1.5 shrink-0 rounded-full bg-live" />}
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{run.cmd} · {state(run)}</span>
            {running
              ? <Button size="xs" variant="outline" onClick={() => gyoza.stop(run.id)}><SquareIcon className="fill-current" /> Stop</Button>
              : run.output.length > 0 && <Button size="xs" variant="outline" disabled={busy} onClick={() => report(run)}>Send output to the agent</Button>}
          </div>
          {run.problem && <p className="text-destructive">{run.problem}</p>}
          {/* Reversed, so the newest line stays in view unless the person scrolls up. */}
          <div className="flex min-h-0 flex-1 flex-col-reverse overflow-auto rounded-xl border bg-card p-3 scrollbar-thin">
            <pre className="mb-auto font-mono text-xs leading-5">{run.output.join("\n")}</pre>
          </div>
        </>
      )}
    </>
  )
}
