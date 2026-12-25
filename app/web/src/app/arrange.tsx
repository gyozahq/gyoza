import { useState } from "react"
import { recent, threadPath, useAgents, useProjects } from "@/app/data"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { chatTitle, desktop } from "@/lib/gyoza"
import type { Pane, Side, Tree } from "@/lib/layout"

export function Arrange({ folder, thread, layouts, insert, save, restore, single, close }: {
  folder: string; thread?: string; layouts: Record<string, Tree>
  insert: (pane: Pane, side: Side) => void; save: (name: string) => void
  restore: (tree: Tree) => void; single: () => void; close: () => void
}) {
  const [name, setName] = useState("")
  const [side, setSide] = useState<Side>("right")
  const projects = useProjects()
  const agents = useAgents()
  const id = crypto.randomUUID()
  const page = (path: string) => insert({ id, kind: "page", path, folder: path.startsWith("/thread/new") ? folder : undefined }, side)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className="max-h-[85vh] overflow-auto">
        <DialogHeader><DialogTitle>Arrange panes</DialogTitle></DialogHeader>
        <div className="flex flex-wrap items-center gap-1 text-sm">
          Split
          {(["left", "right", "up", "down"] as const).map((d) => (
            <Button key={d} size="sm" variant={side === d ? "secondary" : "ghost"} aria-pressed={side === d} onClick={() => setSide(d)}>
              {{ left: "Left", right: "Right", up: "Top", down: "Bottom" }[d]}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => page(threadPath({ id: "new:" + id }))}>New chat</Button>
          {desktop && <Button variant="outline" onClick={() => insert({ id, kind: "terminal", folder }, side)}>Terminal</Button>}
          {(["changes", "run"] as const).map((kind) => <Button key={kind} variant="outline" className="capitalize" onClick={() => insert({ id, kind, folder, thread }, side)}>{kind}</Button>)}
          <Button variant="outline" onClick={() => insert({ id, kind: "file", folder }, side)}>File</Button>
        </div>
        <div className="max-h-44 overflow-auto">
          {agents.data?.map((a) => <Button key={a.name} className="w-full justify-start" variant="ghost" onClick={() => page("/agent/" + encodeURIComponent(a.name))}>Agent · {a.name}</Button>)}
          {recent(projects.data).map((c) => <Button key={c.id} className="w-full justify-start" variant="ghost" onClick={() => page(threadPath(c))}><span className="truncate">{chatTitle(c.title)}</span></Button>)}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(name.trim()) }}>
          <Input placeholder="Layout name" aria-label="Layout name" value={name} onChange={(e) => setName(e.target.value)} />
          <Button disabled={!name.trim()}>{Object.hasOwn(layouts, name.trim()) ? "Update layout" : "Save layout"}</Button>
        </form>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={single}>Single view</Button>
          {Object.entries(layouts).map(([key, tree]) => <Button key={key} variant="outline" onClick={() => restore(tree)}>{key}</Button>)}
        </div>
      </DialogContent>
    </Dialog>
  )
}
