import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, FileDiffIcon, Maximize2Icon, Minimize2Icon,
  PencilIcon, SquareArrowOutUpRightIcon, SquareIcon, Undo2Icon,
} from "lucide-react"
import { useContext, useEffect, useState, useSyncExternalStore } from "react"

import { usePrWatch, usePullStatus } from "@/app/pull"
import { threadKey, useThreadState } from "@/app/thread-store"
import { WebLink } from "@/app/web-link"
import { useOpened } from "@/lib/opened"
import { Diff, Editor, FindingRow } from "@/app/diff"
import { Findings, Selection, type Finding, type Picks, parseDiff, readView, saveView, type FileDiff, type Note, type View } from "@/app/diff-model"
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
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ago, desktop, gyoza, type Changes, type FileChange } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const useChanges = (folder: string, busy: boolean) =>
  useQuery({ queryKey: ["changes", folder], queryFn: () => gyoza.changes(folder), refetchInterval: busy ? 2_500 : 15_000 })

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const sentence = (problem: unknown) => String(problem).replace(/^Error: /, "")
const TREE = 8

/** Opens and closes the panel, and says how many files changed. */
export function ChangesButton({ folder, busy, open, onClick }: { folder: string; busy: boolean; open: boolean; onClick: () => void }) {
  const { data, refetch } = useChanges(folder, busy)
  useEffect(() => {
    if (!busy) void refetch() // one last look when the agent stops
  }, [busy, refetch])
  const pending = data?.files.filter((f) => !f.committed).length ?? 0
  return (
    <Button variant={open ? "secondary" : "ghost"} size="sm" aria-pressed={open} onClick={onClick}>
      <FileDiffIcon /> <span className="@max-[640px]/thread:sr-only">Changes</span>
      {pending > 0 && <span className="text-muted-foreground tabular-nums">{pending}</span>}
    </Button>
  )
}

type Props = {
  folder: string
  thread: string
  busy: boolean
  onAsk: (text: string) => void
  wide?: boolean
  onWide?: (wide: boolean) => void
  focus?: string
  tab?: "changes" | "run"
  onTab?: (tab: "changes" | "run") => void
}

/** The panel beside a thread: what changed in its folder, and running the project. */
export function ThreadPanel(props: Props) {
  const running = useRun(props.folder)?.code === null
  const tab = desktop && props.tab === "run" ? "run" : "changes"
  return (
    <Tabs value={tab} onValueChange={(next) => { if (next === "changes" || (desktop && next === "run")) props.onTab?.(next) }} className="h-full min-h-0 gap-0">
      <div className="flex h-12 shrink-0 items-center px-3" data-tauri-drag-region>
        <TabsList>
          <TabsTrigger value="changes">Changes</TabsTrigger>
          {desktop && <TabsTrigger value="run">Run{running && <span className="size-1.5 rounded-full bg-live" />}</TabsTrigger>}
        </TabsList>
      </div>
      <TabsContent value="changes" className="min-h-0 overflow-y-auto px-3 pb-6 scrollbar-thin">
        <ChangesTab key={props.folder} {...props} />
      </TabsContent>
      {desktop && (
        <TabsContent value="run" className="flex min-h-0 flex-col gap-3 px-3 pb-3">
          <RunTab key={props.folder} {...props} />
        </TabsContent>
      )}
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
export function Confirm({ title, about, yes, onYes, children }: { title: string; about: string; yes: string; onYes: () => void; children: React.ReactElement }) {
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

function bar(data: Changes) {
  const bits = [data.branch || "no branch"]
  if (data.base) bits.push(`from ${data.base}`)
  if (data.ahead) bits.push(`${data.ahead} ahead`)
  if (data.behind) bits.push(`${data.behind} behind`)
  return bits.join(" · ")
}

function ChangesTab({ folder, thread, busy, onAsk, wide, onWide, focus }: Props) {
  const { data, error, isPending } = useChanges(folder, busy)
  const [notes, setNotes] = useState(() => written.get(folder) ?? [])
  const [view, setView] = useState<View>(readView)
  const [commit, setCommit] = useState("")
  const [picked, setPicked] = useState(focus ?? "")
  const keep = (next: Note[]) => { written.set(folder, next); setNotes(next) }
  const chat = useThreadState(threadKey(thread))
  const last = chat.marks.findLast((m) => m.folder === folder && m.after)
  const [selection, setSelection] = useState<{ version: string; picks: Picks }>()
  const [menu, setMenu] = useState(false)
  const [reviewing, setReviewing] = useState("")
  const [result, setResult] = useState<{ scope: string; diff: string; items: Finding[]; summary: string }>()
  const [problem, setProblem] = useState("")
  const branch = commit === "branch"
  const turn = commit === "turn"
  const revision = turn && last ? `turn:${last.id}:${last.after}` : commit
  const shown = useQuery({
    queryKey: ["changes", folder, revision],
    queryFn: () => gyoza.changes(folder, revision),
    enabled: !!commit && !branch,
  })

  const local = (path: string) => (path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path)
  const targetFocus = `${focus ?? ""}\0${folder}`
  const [lastFocus, setLastFocus] = useState(targetFocus)
  if (lastFocus !== targetFocus) {
    setLastFocus(targetFocus)
    if (focus) { setPicked(local(focus)); setCommit("") }
  }

  if (isPending) return <div className="flex flex-col gap-2"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div>
  if (!data) return <p className="text-destructive">Could not read the changes. {sentence(error)}</p>
  if (!data.git) {
    return merged.has(folder)
      ? <Nothing title="Merged">The work is now in {merged.get(folder)}, and this thread's copy is removed.</Nothing>
      : <Nothing title="Nothing to compare">This folder is not a git repo.</Nothing>
  }

  const pending = data.files.filter((f) => !f.committed)
  const scope = branch ? "branch" : "pending"
  const raw = branch ? data.diff : commit ? shown.data?.diff ?? "" : data.pending
  const diffs = parseDiff(raw)
  const files = branch ? data.files.filter((f) => diffs.has(f.path)) : commit ? shown.data?.files ?? [] : pending
  const rev = turn ? last?.after : branch ? undefined : commit || undefined
  const stale = !!selection?.picks.size && selection.version !== data.version
  const picks: Picks = selection && !stale ? selection.picks : new Map()
  const blocks = new Set(pending.filter((f) => !data.cut && f.status === "M").map((f) => f.path))
  const pick = (file: string, block?: number) => {
    const next = new Map(picks)
    const before = picks.get(file)
    if (block === undefined) {
      if (before === null) next.delete(file)
      else next.set(file, null)
    } else {
      const all = diffs.get(file)!.lines.filter((l) => l.kind === "hunk").map((_, i) => i)
      const selected = new Set(before === null ? all : before)
      if (selected.has(block)) selected.delete(block)
      else selected.add(block)
      if (selected.size) next.set(file, [...selected])
      else next.delete(file)
    }
    setSelection({ version: data.version, picks: next })
  }
  const review = async (tool: string, target: string) => {
    setReviewing(tool)
    setMenu(false)
    setProblem("")
    setResult(undefined)
    try {
      const r = await gyoza.review(folder, tool, target)
      setResult({ scope: target, diff: target === "branch" ? data.diff : data.pending, items: r.findings, summary: r.summary })
      setCommit(target === "branch" ? "branch" : "")
      setPicked(r.findings[0]?.file ?? "")
    } catch (e) { setProblem(sentence(e)) }
    finally { setReviewing("") }
  }
  const active = (!commit || branch) && result?.scope === scope && result.diff === raw ? result : undefined
  const items = active?.items ?? []
  const remove = (item: Finding, fix: boolean) => {
    if (fix) onAsk(`Please fix this review finding in ${item.file}:${item.line}: ${item.text}`)
    if (active) setResult({ ...active, items: items.filter((x) => x !== item) })
  }
  const names = files.map((f) => f.path)
  const current = names.includes(picked) ? picked : names[0] ?? ""
  const at = Math.max(0, names.indexOf(current))
  const send = () => {
    onAsk("Please address these notes on your changes:\n" + notes.map((n) => `- ${n.file}:${n.line} (\`${n.code.slice(0, 80)}\`): ${n.text}`).join("\n"))
    keep([])
  }
  const pickView = (next: View) => { saveView(next); setView(next) }
  const step = (d: number) => { if (names.length) setPicked(names[(at + d + names.length) % names.length]) }

  const list = { folder, files, diffs, busy, notes, onNote: (n: Note) => keep([...notes, n]), view, rev }
  return (
    <Selection.Provider value={commit || busy || reviewing || data.conflicts.length ? null : { picks, pick, blocks }}>
    <Findings.Provider value={{ items, busy, remove }}>
    <div className={cn("flex flex-col gap-3", wide && "h-full min-h-0")}>
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{bar(data)}</p>
        <div className="flex flex-wrap items-center gap-2">
        <Tabs value={view} onValueChange={(v) => pickView(v === "split" ? "split" : "unified")}>
          <TabsList>
            <TabsTrigger value="unified">Unified</TabsTrigger>
            <TabsTrigger value="split">Side by side</TabsTrigger>
          </TabsList>
        </Tabs>
        {wide && names.length > 1 && (
          <>
            <Button size="icon-xs" variant="ghost" aria-label="Previous file" onClick={() => step(-1)}><ChevronLeftIcon /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Next file" onClick={() => step(1)}><ChevronRightIcon /></Button>
          </>
        )}
        {onWide && (
          <Button size="icon-xs" variant="ghost" aria-label={wide ? "Close full width" : "Open full width"} onClick={() => onWide(!wide)}>
            {wide ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
        )}
        {desktop && (
          <Button size="sm" variant="ghost" onClick={() => { setProblem(""); gyoza.openFolder(folder).catch((e) => setProblem(sentence(e))) }}>
            <SquareArrowOutUpRightIcon /> Open in your editor
          </Button>
        )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant={!commit ? "secondary" : "ghost"} onClick={() => setCommit("")}>Uncommitted</Button>
        {data.base && <Button size="sm" variant={branch ? "secondary" : "ghost"} onClick={() => setCommit("branch")}>Whole branch</Button>}
        {last && <Button size="sm" variant={turn ? "secondary" : "ghost"} onClick={() => setCommit("turn")}>Last turn</Button>}
        <Button size="sm" variant="outline" disabled={busy || !!reviewing} aria-expanded={menu} onClick={() => setMenu(!menu)}>
          {reviewing ? <><Spinner /> Reviewing with {reviewing}</> : "Review"}
        </Button>
      </div>
      {menu && ["pending", "branch"].map((target) => (
        <div key={target} className="flex items-center gap-2 text-xs">
          {target === "pending" ? "Uncommitted" : "Whole branch"}
          {["Claude", "Codex"].map((tool) => (
            <Button key={tool} size="sm" variant="outline" disabled={busy || (target === "pending" ? !data.pending : !data.base || !data.diff)}
              onClick={() => review(tool.toLowerCase(), target)}>{tool}</Button>
          ))}
        </div>
      ))}
      {problem && <p className="text-destructive">{problem}</p>}
      {active?.summary && <p className="whitespace-pre-wrap">{active.summary}</p>}
      {items.map((item, i) => diffs.get(item.file)?.lines.some((l) => l.kind !== "del" && l.kind !== "hunk" && l.at === item.line)
        ? <Button key={i} size="sm" variant="ghost" className="justify-start truncate" onClick={() => setPicked(item.file)}>{item.file}:{item.line}</Button>
        : <div key={i}>{item.file}:{item.line}<FindingRow item={item} /></div>)}
      {data.remote && <PullStatus thread={thread} folder={folder} branch={data.branch} busy={busy} onAsk={onAsk} />}
      {notes.length > 0 && (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={send}>Send {plural(notes.length, "note")} to the agent</Button>
          <Button size="sm" variant="ghost" onClick={() => keep([])}>Discard</Button>
        </div>
      )}
      {!commit && stale && (
        <p className="text-xs text-wait">Changes moved. Select again or <button className="underline" onClick={() => setSelection(undefined)}>clear selection</button>.</p>
      )}
      {!commit && !stale && <Actions folder={folder} data={data} busy={busy || !!reviewing} onAsk={onAsk} picks={picks} clear={() => setSelection(undefined)} />}
      {commit && !branch && shown.isPending ? <Skeleton className="h-9" />
        : commit && !branch && shown.error ? <p className="text-destructive">{sentence(shown.error)}</p>
        : !files.length && <Nothing title="No changes">No files changed in this view.</Nothing>}
      {wide ? (
        <div className="grid min-h-0 flex-1 grid-cols-[16rem_1fr] gap-3 max-md:grid-cols-1 max-md:overflow-y-auto">
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto scrollbar-thin">
            <FileList {...list} picked={current} onPick={setPicked} wide />
            <History data={data} commit={commit} onCommit={setCommit} wide />
          </div>
          <Picked {...list} file={files.find((f) => f.path === current)} />
        </div>
      ) : (
        <>
          {!!files.length && <FileList key={commit} {...list} picked={picked} onPick={setPicked} />}
          {!commit && focus && !pending.some((f) => f.path === local(focus)) && data.files.some((f) => f.path === local(focus)) && (
            <FileList {...list} files={data.files.filter((f) => f.path === local(focus))} diffs={parseDiff(data.diff)} picked={picked} onPick={setPicked} rev="HEAD" />
          )}
          <History data={data} commit={commit} onCommit={setCommit} />
        </>
      )}
      {(commit && !branch ? shown.data?.cut : data.cut) && <p className="text-xs text-muted-foreground">The changes are too long to show in full.</p>}
    </div>
    </Findings.Provider>
    </Selection.Provider>
  )
}

function PullStatus({ thread, folder, branch, busy, onAsk }: Pick<Props, "folder" | "busy" | "onAsk"> & { thread: string; branch: string }) {
  const queries = useQueryClient()
  const { data, error } = usePullStatus(folder, branch)
  const watch = usePrWatch(thread)
  const [problem, setProblem] = useState("")
  const turn = (on: boolean) => {
    setProblem("")
    void watch.turn(on).catch((e) => setProblem(sentence(e)))
  }
  // The minute refresh also checks the watch: new failures and comments go to the thread's agent.
  useEffect(() => {
    if (!data?.number || !watch.data?.on) return
    void gyoza.prPoll(thread)
      .then((state) => { if (!state.on) void queries.invalidateQueries({ queryKey: ["pr-watch", thread] }) })
      .catch(() => {})
  }, [data, watch.data?.on, thread, queries])
  if (error) return <p className="text-xs text-muted-foreground">{sentence(error)}</p>
  if (!data?.number) return null
  return (
    <section className="flex max-h-56 shrink-0 flex-col gap-2 overflow-y-auto rounded-xl border bg-card p-2 text-xs scrollbar-thin">
      <div className="flex items-center gap-2">
        <WebLink href={data.url}>#{data.number} {data.title} · {data.state}</WebLink>
        <label className="ml-auto flex items-center gap-1.5 text-muted-foreground">
          <Switch size="sm" aria-label="Watch pull request" checked={!!watch.data?.on} disabled={busy || watch.isPending}
            onCheckedChange={turn} />
          Watch
        </label>
      </div>
      {(problem || watch.error) && <p className="text-destructive">{sentence(problem || watch.error)}</p>}
      {data.checks.map((check, i) => (
        <div key={i}>
          <WebLink href={check.url}>{check.name} · {check.state}</WebLink>
          {["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(check.state) &&
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAsk(`Please fix the failing check ${check.name} (${check.state}) on ${data.url} ${check.url ?? ""}`)}>Fix</Button>}
        </div>
      ))}
      {data.comments.map((comment, i) => (
        <div key={i} className="wrap-anywhere">
          <WebLink href={comment.url}>{comment.text}</WebLink>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAsk(`Please address this pull request comment (${comment.url}):
${comment.text}`)}>Send to agent</Button>
        </div>
      ))}
    </section>
  )
}

function History({ data, commit, onCommit, wide }: {
  data: Changes; commit: string; onCommit: (id: string) => void; wide?: boolean
}) {
  const own = data.commits.length > 0  // otherwise the folder's earlier commits
  const shown = own ? data.commits : data.history ?? []
  if (!shown.length) return null
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-xs font-medium text-muted-foreground">History{own && data.base ? ` since ${data.base}` : ""}</h2>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {shown.map((c) => (
          <button key={c.id} type="button" onClick={() => onCommit(commit === c.id ? "" : c.id)}
            className={cn("flex w-full items-baseline gap-2 px-2 py-1.5 text-left hover:bg-muted", commit === c.id && "bg-muted")}>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{c.id}</span>
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
            {!wide && <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{c.author}</span>}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{c.time ? ago(c.time) : ""}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

function FileList({ folder, files, diffs, busy, notes, onNote, view, picked, onPick, wide, rev }: {
  folder: string; files: FileChange[]; diffs: Map<string, FileDiff>; busy: boolean; notes: Note[]
  onNote: (n: Note) => void; view: View; picked: string; onPick: (path: string) => void; wide?: boolean; rev?: string
}) {
  if (!files.length) return <p className="px-1 text-xs text-muted-foreground">No files in this change.</p>
  const rows = files.length >= TREE ? tree(files) : files.map((file) => ({ file, depth: 0, dir: "" }))
  return (
    <div className="divide-y overflow-hidden rounded-xl border bg-card">
      {rows.map((row) => row.dir
        ? <p key={row.dir} className="truncate px-2 py-1 font-mono text-xs text-muted-foreground" style={{ paddingLeft: 8 + row.depth * 12 }}>{row.dir.split("/").filter(Boolean).pop()}/</p>
        : (
          <FileRow key={row.file!.path} folder={folder} file={row.file!} diff={diffs.get(row.file!.path)} busy={busy} notes={notes}
            onNote={onNote} view={view} open={wide ? false : picked === row.file!.path} picked={picked === row.file!.path}
            onPick={() => onPick(row.file!.path)} wide={wide} rev={rev ?? (row.file!.status === "D" ? "HEAD" : undefined)} depth={row.depth} />
        ))}
    </div>
  )
}

function tree(files: FileChange[]) {
  const rows: { file?: FileChange; depth: number; dir: string }[] = []
  const seen = new Set<string>()
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = file.path.split("/")
    for (let n = 0; n < parts.length - 1; n++) {
      const dir = parts.slice(0, n + 1).join("/")
      if (!seen.has(dir)) { seen.add(dir); rows.push({ depth: n, dir }) }
    }
    rows.push({ file, depth: parts.length - 1, dir: "" })
  }
  return rows
}

function FileRow({ folder, file, diff, busy, notes, onNote, view, open, picked, onPick, wide, rev, depth }: {
  folder: string
  file: FileChange
  diff?: FileDiff
  busy: boolean
  notes: Note[]
  onNote: (n: Note) => void
  view: View
  open: boolean
  picked: boolean
  onPick: () => void
  wide?: boolean
  rev?: string
  depth: number
}) {
  const queries = useQueryClient()
  const [error, setError] = useState("")
  const [editing, setEditing] = useState(false)
  const selection = useContext(Selection)
  const review = useContext(Findings)
  const found = review?.items.some((item) => item.file === file.path)
  const [shown, setShown] = useOpened(!!open || !!found, !!open)
  const checkbox = selection && !file.committed && (
    <input type="checkbox" aria-label={`Select ${file.path}`} checked={selection.picks.get(file.path) === null}
      ref={(el) => { if (el) el.indeterminate = !!selection.picks.get(file.path) }} onChange={() => selection.pick(file.path)} />
  )
  const source = useQuery({
    queryKey: ["file", folder, file.path, rev ?? ""],
    queryFn: () => gyoza.file(folder, file.path, rev),
    enabled: shown || !!wide || editing,
  })
  const name = file.path.slice(file.path.lastIndexOf("/") + 1)
  const isNew = file.status === "A"
  const editable = file.status !== "D" && !rev
  const act = async (work: () => Promise<unknown>) => {
    setError("")
    try { await work() } catch (problem) { setError(sentence(problem)) }
    await queries.invalidateQueries({ queryKey: ["changes", folder] })
  }
  const save = async (text: string) => {
    if (busy) throw new Error("Stop the agent to edit files.")
    await gyoza.saveFile(folder, file.path, text)
    await queries.invalidateQueries({ queryKey: ["changes", folder] })
    await queries.invalidateQueries({ queryKey: ["file", folder, file.path] })
  }
  const label = (
    <>
      <span className="w-4 shrink-0 text-center font-mono text-xs text-muted-foreground">{file.status}</span>
      <span className="min-w-0 flex-1 truncate" title={file.from ? `${file.from} → ${file.path}` : file.path}>
        {file.from ? <><span className="text-muted-foreground">{file.from.split("/").pop()}</span> → {name}</> : name}
      </span>
      {diff && <span className="shrink-0 text-xs tabular-nums"><span className="text-good">+{diff.added}</span> <span className="text-destructive">−{diff.removed}</span></span>}
    </>
  )
  if (wide) {
    return (
      <div className="flex items-center gap-1 px-2">{checkbox}
      <button type="button" onClick={onPick} className={cn("flex w-full items-center gap-1.5 py-1.5 pr-2 text-left", picked && "bg-muted")}
        style={{ paddingLeft: 8 + depth * 12 }}>{label}</button></div>
    )
  }
  return (
    <Collapsible open={shown} onOpenChange={setShown}>
      <div className="flex items-center gap-1 pr-1.5" style={{ paddingLeft: depth * 12 }}>
        {checkbox}
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 py-2 pl-2 text-left" title={file.path} onClick={onPick}>
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
          {label}
        </CollapsibleTrigger>
        {file.status !== "D" && (
          <Button size="icon-xs" variant="ghost" aria-label="Open in your editor" title="Open in your editor" onClick={() => act(() => gyoza.openFile(folder, file.path))}>
            <SquareArrowOutUpRightIcon />
          </Button>
        )}
        {editable && (
          <Button size="icon-xs" variant="ghost" disabled={busy || !!diff?.binary} aria-label="Edit this file"
            title={busy ? "Stop the agent to edit files" : "Edit this file"} aria-pressed={editing}
            onClick={() => { setError(""); setEditing(!editing); setShown(true) }}>
            <PencilIcon />
          </Button>
        )}
        {selection && !file.committed && (
          <Confirm
            title={`Undo ${name}?`}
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
        {editing
          ? source.isPending ? <div className="p-3"><Skeleton className="h-40" /></div>
            : source.data?.binary ? <p className="px-3 py-2 text-xs text-muted-foreground">Not a text file, so it can't be edited here.</p>
            : source.error ? <p className="px-3 py-2 text-xs text-destructive">{sentence(source.error)}</p>
            : <Editor text={source.data?.text ?? ""} busy={busy} onSave={save} onClose={() => setEditing(false)} />
          : diff
            ? <Diff file={file.path} diff={diff} notes={notes} onNote={onNote} view={view} source={source.data?.text} />
            : <p className="px-3 py-2 text-xs text-muted-foreground">Too long to show here.</p>}
      </CollapsibleContent>
    </Collapsible>
  )
}

function Picked({ folder, file, diffs, busy, notes, onNote, view, rev }: {
  folder: string; file?: FileChange; diffs: Map<string, FileDiff>; busy: boolean; notes: Note[]; onNote: (n: Note) => void; view: View; rev?: string
}) {
  const queries = useQueryClient()
  const [editing, setEditing] = useState("")
  const source = useQuery({
    queryKey: ["file", folder, file?.path, rev ?? ""],
    queryFn: () => gyoza.file(folder, file!.path, rev),
    enabled: !!file,
  })
  if (!file) return <Nothing title="Pick a file">Choose a file on the left to read its diff.</Nothing>
  const diff = diffs.get(file.path)
  const editable = file.status !== "D" && !rev
  const open = editing === file.path
  const save = async (text: string) => {
    if (busy) throw new Error("Stop the agent to edit files.")
    await gyoza.saveFile(folder, file.path, text)
    await queries.invalidateQueries({ queryKey: ["changes", folder] })
    await queries.invalidateQueries({ queryKey: ["file", folder, file.path] })
  }
  return (
    <div className="min-h-0 overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-2 border-b pr-1.5">
        <p className="min-w-0 flex-1 truncate px-3 py-2 font-mono text-xs">{file.from ? `${file.from} → ${file.path}` : file.path}</p>
        {editable && (
          <Button size="icon-xs" variant="ghost" disabled={busy || !!diff?.binary} aria-label="Edit this file"
            title={busy ? "Stop the agent to edit files" : "Edit this file"} aria-pressed={open}
            onClick={() => setEditing(open ? "" : file.path)}>
            <PencilIcon />
          </Button>
        )}
      </div>
      {open
        ? source.isPending ? <div className="p-3"><Skeleton className="h-40" /></div>
          : source.data?.binary ? <p className="px-3 py-2 text-xs text-muted-foreground">Not a text file, so it can't be edited here.</p>
          : source.error ? <p className="px-3 py-2 text-xs text-destructive">{sentence(source.error)}</p>
          : <Editor key={file.path} text={source.data?.text ?? ""} busy={busy} onSave={save} onClose={() => setEditing("")} />
        : diff
          ? <Diff file={file.path} diff={diff} notes={notes} onNote={onNote} view={view} source={source.data?.text} />
          : <p className="px-3 py-2 text-xs text-muted-foreground">Too long to show here.</p>}
    </div>
  )
}

/** The next step for this folder: commit what is pending, then a pull request or merging the copy back. */
function Actions({ folder, data, busy, onAsk, picks, clear }: Pick<Props, "folder" | "busy" | "onAsk"> & { data: Changes; picks: Picks; clear: () => void }) {
  const queries = useQueryClient()
  const [message, setMessage] = useState("")
  const [doing, setDoing] = useState("")
  const [error, setError] = useState("")
  const [note, setNote] = useState("")
  const [url, setUrl] = useState("")
  const [draft, setDraft] = useState(false)
  const [screens, setScreens] = useState(false)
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
    if (picks.size) await gyoza.selected(folder, "commit", data.version, picks, message.trim())
    else await gyoza.commit(folder, message.trim())
    clear()
    setMessage("")
  })
  const undo = () => act("undo", async () => {
    await gyoza.selected(folder, "undo", data.version, picks, "")
    clear()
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
  const openPullRequest = () => act("pr", async () => {
    setUrl((await gyoza.pullRequest(folder, draft, screens)).url)
    await queries.invalidateQueries({ queryKey: ["pull", folder] })
    if (queries.getQueryData<{ number?: number }>(["pull", folder, data.branch])?.number) setUrl("")
  })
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
      {picks.size > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {plural(picks.size, "file")} selected
          <Confirm title="Undo selected changes?" about="The selected files and blocks will be restored. New files you selected will be deleted." yes="Undo" onYes={undo}>
            <Button size="sm" variant="outline" disabled={off}>Undo selected</Button>
          </Confirm>
          <Button size="sm" variant="ghost" disabled={off} onClick={clear}>Clear</Button>
        </div>
      )}
      {pending || data.conflicts.length > 0 ? (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!off) void commit() }}>
          <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" autoComplete="off" />
          <Button type="submit" disabled={off}>{doing === "commit" && <Spinner />} {picks.size ? "Commit selected" : "Commit all"}</Button>
        </form>
      ) : data.copy && (
        <div className="flex flex-wrap gap-2">
          <Confirm title={`Merge into ${data.into}?`} about="The work goes into the project and this thread's copy is removed." yes="Merge" onYes={merge}>
            <Button size="sm" disabled={off}>{doing === "merge" && <Spinner />} Merge into the project</Button>
          </Confirm>
          {!blocked && (
            <Button size="sm" variant="ghost" disabled={off} onClick={latest}>{doing === "update" && <Spinner />} Bring in the latest</Button>
          )}
        </div>
      )}
      {data.remote && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={off || data.conflicts.length > 0} onClick={openPullRequest}>
            {doing === "pr" && <Spinner />} Open pull request
          </Button>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch size="sm" checked={draft} onCheckedChange={setDraft} aria-label="Open as draft" />
            Draft
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input type="checkbox" checked={screens} onChange={(e) => setScreens(e.target.checked)} />
            Add screenshots (uploaded as a secret gist)
          </label>
        </div>
      )}
      {url && (
        <WebLink href={url}>{url} <ExternalLinkIcon className="inline size-3.5" /></WebLink>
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
