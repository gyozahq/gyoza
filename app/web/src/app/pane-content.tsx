import { useQuery, useQueryClient } from "@tanstack/react-query"
import { lazy, Suspense, useState } from "react"

import { useNewThread, useThread } from "@/app/data"
import { ThreadPanel } from "@/app/thread-panel"
import { accessFor, send, threadKey, update, useThreadState } from "@/app/thread-store"
import { Input } from "@/components/ui/input"
import { desktop, gyoza, isLive } from "@/lib/gyoza"
import type { Pane } from "@/lib/layout"

const Terminal = lazy(() => import("./terminal"))

function FileView({ folder, path, pick }: { folder: string; path?: string; pick: (path?: string) => void }) {
  const [filter, setFilter] = useState("")
  const files = useQuery({ queryKey: ["files", folder], queryFn: () => gyoza.files(folder), enabled: !path })
  const file = useQuery({ queryKey: ["file", folder, path], queryFn: () => gyoza.file(folder, path!), enabled: !!path })
  const reading = path ? file : files
  const items = files.data?.items.filter((f) => !f.dir && f.path.toLowerCase().includes(filter.toLowerCase()))
  return (
    <div className="flex h-full flex-col gap-2 px-3 pb-3">
      {path ? <button className="truncate text-left text-sm text-muted-foreground" onClick={() => pick()}>‹ Files / {path}</button>
        : <Input placeholder="Find a file" aria-label="Find a file" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      {reading.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
      {reading.error && <p className="text-sm text-destructive">{String(reading.error)}</p>}
      {path ? <pre className="overflow-auto font-mono text-xs leading-5 select-text">{file.data?.text}</pre> :
        <div className="overflow-auto text-sm">
          {items?.map((item) => <button key={item.path} className="block w-full rounded-md px-2 py-1 text-left break-all hover:bg-muted" onClick={() => pick(item.path)}>{item.path}</button>)}
          {items?.length === 0 && "No matching files"}
        </div>}
    </div>
  )
}

type ToolPane = Exclude<Pane, { kind: "page" | "empty" }>

export function PaneContent({ pane, replace, wide }: { pane: ToolPane; replace: (p: Pane) => void; wide: boolean }) {
  if (pane.kind === "terminal") return desktop && <Suspense fallback="Opening shell…"><Terminal id={pane.id} folder={pane.folder} /></Suspense>
  if (pane.kind === "file") return <FileView folder={pane.folder} path={pane.path} pick={(path) => replace({ ...pane, path })} />
  return <Review pane={pane} replace={replace} wide={wide} />
}

function Review({ pane, replace, wide }: { pane: Extract<Pane, { kind: "changes" | "run" }>; replace: (p: Pane) => void; wide: boolean }) {
  const { folder, thread = "" } = pane
  const key = threadKey(thread)
  const state = useThreadState(key)
  const saved = thread && !thread.startsWith("new:") ? thread : ""
  const chat = useThread(saved)
  const queries = useQueryClient()
  const start = useNewThread()
  const ask = (text: string) => {
    const tool = state.tool ?? chat.data?.tool ?? "claude"
    const message = {
      text, tool, model: state.settings.model ?? "",
      effort: state.settings.effort ?? "", access: accessFor(tool, state.settings.access), browser: "" as const, own: false, from: "", without: [], off: state.settings.off ?? [], files: [],
    }
    if (!thread) return start(folder, message)
    if (saved && !state.session) update(key, { session: key })
    void send(key, message, folder, queries)
  }
  const tab = pane.kind === "run" && !desktop ? "changes" : pane.kind
  return <ThreadPanel folder={folder} thread={thread} tab={tab} onTab={(kind) => replace({ ...pane, kind })} wide={wide}
    busy={!!state.run || (!!chat.data && isLive(chat.data))} onAsk={ask} />
}
