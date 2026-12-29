import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowDownToLineIcon, ServerIcon } from "lucide-react"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { desktop, gyoza, paired, type MovePreview, type MoveResult, type ThreadMove } from "@/lib/gyoza"

const local = desktop || (!paired && ["127.0.0.1", "localhost"].includes(window.location.hostname))
const key = (thread: string) => ["thread-moves", thread]

export function useThreadMoves(thread: string, tool?: string) {
  const supported = local && !!thread && (tool === "claude" || tool === "codex")
  const query = useQuery({ queryKey: key(thread), queryFn: () => gyoza.threadMoves(thread), enabled: supported, refetchInterval: 5_000, retry: false })
  const rows = query.data ?? []
  return {
    enabled: supported && query.isSuccess,
    active: rows.find(r => r.state !== "returned" && r.state !== "cancelled"),
    results: rows.flatMap(r => r.state === "returned" && r.result ? [{ ...r.result, id: r.id }] : []),
  }
}

const errorText = (err: unknown) => String(err).replace(/^Error:\s*/, "")

export function ThreadMoveButton({ thread, busy }: { thread: string; busy: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button variant="ghost" size="sm" aria-label="Move to host" title="Move to host" disabled={busy} onClick={() => setOpen(true)}>
      <ServerIcon /> <span className="@max-[640px]/thread:sr-only">Move to host</span>
    </Button>
    {open && <MoveDialog thread={thread} close={() => setOpen(false)} />}
  </>
}

function MoveDialog({ thread, close }: { thread: string; close: () => void }) {
  const query = useQuery({ queryKey: ["move-peers"], queryFn: gyoza.movePeers, retry: false })
  const cache = useQueryClient()
  const [host, setHost] = useState("")
  const [project, setProject] = useState("")
  const [task, setTask] = useState("")
  const [preview, setPreview] = useState<MovePreview>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const hostField = useId()
  const peers = query.data?.peers ?? []
  const destination = peers.find(p => p.id === host)
  const act = async () => {
    setSaving(true)
    setError("")
    try {
      if (!preview) setPreview(await gyoza.previewMove(thread, host, project.trim(), task))
      else {
        const row = await gyoza.moveThread(thread, host, project.trim(), task, preview.confirm)
        cache.setQueryData<ThreadMove[]>(key(thread), rows => [row, ...(rows ?? [])])
        close()
      }
    } catch (e) {
      setError(errorText(e))
      void cache.invalidateQueries({ queryKey: key(thread) })
    } finally {
      setSaving(false)
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving) close() }}>
    <DialogContent className="glass-card max-h-[85dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Move to host</DialogTitle>
        <DialogDescription>Run one task on another computer with its own provider sign-in. Local replies pause until the host releases the thread.</DialogDescription>
      </DialogHeader>
        {!preview && <div className="grid gap-3">
          {query.isPending && <p role="status" className="text-sm text-muted-foreground">Looking for linked computers…</p>}
          {query.isError && <p role="alert" className="text-sm text-destructive">{errorText(query.error)}</p>}
          {query.isSuccess && !peers.length && <p className="text-sm text-muted-foreground">No linked execution hosts are available. Link both computers to the same account, then approve this source for a project on the host.</p>}
          {!!peers.length && <>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={hostField}>Destination computer</label>
              <select id={hostField} value={host} onChange={e => setHost(e.target.value)} className="h-9 min-w-0 rounded-md border bg-background px-2.5 text-sm">
                <option value="">Choose a host</option>
                {peers.map(p => <option key={p.id} value={p.id} disabled={p.online === false}>{p.name}{p.online === false ? " (offline)" : ""}</option>)}
              </select>
            </div>
            <label className="grid gap-1.5 text-sm">Approved project label
              <Input value={project} onChange={e => setProject(e.target.value)} placeholder="e.g. app" autoComplete="off" maxLength={100} />
            </label>
            <label className="grid gap-1.5 text-sm">Task to run on the host
              <Textarea value={task} onChange={e => setTask(e.target.value)} placeholder="What should the host do next?" />
            </label>
          </>}
        </div>}
        {preview && <div className="grid min-w-0 gap-3 text-sm">
          <p>Send the following to <strong>{destination?.name ?? preview.host}</strong>, project <strong>{preview.label}</strong>.</p>
          <p className="break-all text-muted-foreground">Destination ID: <code>{preview.host}</code></p>
          <p className="text-muted-foreground">Review both sections for private data. The host starts a separate provider session; the original session and your sign-in do not move.</p>
          <p className="break-all text-muted-foreground">Base commit: <code>{preview.base}</code></p>
          <div>
            <h3 className="mb-1 font-medium">Summary and task</h3>
            <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md border p-2 text-xs">{preview.summary}</pre>
          </div>
          <div>
            <h3 className="mb-1 font-medium">Tracked changes ({preview.files.length})</h3>
            {preview.diff ? <pre className="max-h-44 overflow-auto rounded-md border p-2 text-xs">{preview.diff}</pre>
              : <p className="text-muted-foreground">No tracked changes to send.</p>}
          </div>
          <p className="break-words text-muted-foreground">Not sent: full chat, tool output, ignored files and untracked files{preview.not_sent.length ? ` (${preview.not_sent.join(", ")})` : ""}.</p>
        </div>}
        {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {preview && <Button variant="outline" disabled={saving} onClick={() => { setPreview(undefined); setError("") }}>Edit scope</Button>}
          <Button variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
          <Button disabled={saving || !host || !project.trim() || !task.trim()} onClick={() => void act()}>
            {saving ? preview ? "Sending…" : "Preparing…" : preview ? "Confirm and move" : "Review what will be sent"}
          </Button>
        </div>
    </DialogContent>
  </Dialog>
}

export function ThreadMoveStatus({ thread, move }: { thread: string; move: ThreadMove }) {
  const cache = useQueryClient()
  const [checking, setChecking] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const back = async () => {
    setChecking(true)
    setError("")
    setNote("")
    try {
      const value = await gyoza.returnThread(move.id)
      cache.setQueryData<ThreadMove[]>(key(thread), rows =>
        value.state === "cancelled" ? (rows ?? []).filter(r => r.id !== move.id) : (rows ?? []).map(r => r.id === value.id ? value : r))
      if (value.host_state) setNote("The host is still working. Check again after it finishes.")
    } catch (e) {
      setError(errorText(e))
      void cache.invalidateQueries({ queryKey: key(thread) })
    } finally {
      setChecking(false)
    }
  }
  return <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm">
    <div className="min-w-0 flex-1">
      <p className="font-medium">{move.state === "pending" ? "Move not confirmed" : move.state === "receiving" ? "Waiting for the host to release" : "This thread is on its execution host"}</p>
      <p className="break-words text-muted-foreground">{move.host} · {move.label} · Local replies paused</p>
      {move.state === "away" && <p className="text-muted-foreground">Work can continue if this computer disconnects. Bring back applies clean changes or saves a patch.</p>}
      {note && <p role="status" className="text-muted-foreground">{note}</p>}
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
    </div>
    <Button size="sm" variant="outline" disabled={checking} onClick={() => void back()}>
      <ArrowDownToLineIcon /> {checking ? "Checking…" : move.state === "pending" ? "Check host" : "Bring back"}
    </Button>
  </div>
}

export function ThreadMoveReceipt({ result }: { result: MoveResult }) {
  return <section className="glass-card min-w-0 rounded-xl border px-4 py-3 text-sm" aria-label="Host work returned">
    <div className="flex items-center gap-2 font-medium"><ServerIcon className="size-4 shrink-0" /> Work returned from host</div>
    <p className="mt-1 break-words text-muted-foreground">
      {result.host} · Separate {result.tool === "claude" ? "Claude Code" : "Codex"} session
      {result.session ? ` (${result.session})` : ""} · {result.limited ? "Plan limit reached" : result.ok ? "Completed" : "Did not complete"}
    </p>
    <p className="mt-2">{result.changes}</p>
    {result.patch_path && <p className="mt-1 break-all text-xs text-muted-foreground">Saved patch: {result.patch_path}</p>}
    {result.reply && <p className="mt-2 whitespace-pre-wrap break-words">{result.reply}</p>}
  </section>
}
