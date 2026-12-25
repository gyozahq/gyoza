import { DiffIcon, FileIcon, FolderIcon, LayoutPanelLeftIcon, SaveIcon, SquareTerminalIcon } from "lucide-react"
import { useState } from "react"

import { recent, threadPath, useAgents, usePlans, useProjects } from "@/app/data"
import { AgentMark, ToolLogo } from "@/app/marks"
import { usePaneFocus } from "@/app/pane-focus"
import { useEscape } from "@/app/shortcuts"
import { update } from "@/app/thread-store"
import { Command, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
import { chatTitle, desktop, type Tool } from "@/lib/gyoza"
import type { Pane, Tree } from "@/lib/layout"

type Row = { value: string; label: string; icon: React.ReactNode; note?: string; run: () => void }

/** The new half of a cut: one box and one short list of what can go there. */
export function PanePicker({ pane, layouts, pick, restore, save, close }: {
  pane: Extract<Pane, { kind: "empty" }>
  layouts: Record<string, Tree>
  pick: (pane: Pane) => void
  restore: (tree: Tree) => void
  save: (name: string) => void
  close: () => void
}) {
  const active = usePaneFocus()
  const projects = useProjects()
  const plans = usePlans()
  const agents = useAgents()
  const [folder, setFolder] = useState(pane.folder)
  const [choosing, choose] = useState(false)
  const [text, setText] = useState("")
  const [at, setAt] = useState("")
  const query = text.trim().toLowerCase()
  const type = (next: string) => { setText(next); setAt("") }
  const swap = (on: boolean) => { choose(on); type("") }
  useEscape(active, () => (choosing ? swap(false) : close()))

  const all = projects.data ?? []
  const names = new Map(all.flatMap((p) => p.chats.map((c) => [c.id, p.name] as const)))
  const here = all.find((p) => p.path === folder || p.chats.some((c) => c.cwd === folder))?.name
    ?? folder.split("/").pop() ?? ""
  const id = () => crypto.randomUUID()
  const has = (row: Row) => `${row.label} ${row.note ?? ""}`.toLowerCase().includes(query)

  const chat = (tool: Tool, name: string): Row => ({
    value: "new:" + tool, label: `New ${name} chat`, icon: <ToolLogo tool={tool} />,
    run: () => {
      const draft = "new:" + id()
      update(draft, { settings: { tool } })
      pick({ id: id(), kind: "page", path: threadPath({ id: draft }), folder, tool })
    },
  })
  const things: Row[] = [
    ...(desktop ? [{ value: "terminal", label: "Terminal", icon: <SquareTerminalIcon />, run: () => pick({ id: id(), kind: "terminal", folder }) }] : []),
    ...(plans.data ?? []).filter((p) => p.installed).map((p) => chat(p.tool, p.name)),
    { value: "changes", label: "Changes", icon: <DiffIcon />,
      run: () => pick({ id: id(), kind: "changes", folder, thread: folder === pane.folder ? pane.thread : undefined }) },
    { value: "files", label: "Files", icon: <FileIcon />, run: () => pick({ id: id(), kind: "file", folder }) },
  ]
  const threads: Row[] = recent(all).filter((c) => !c.archived).map((c) => ({
    value: c.id, label: chatTitle(c.title), note: names.get(c.id), icon: <ToolLogo tool={c.tool} />,
    run: () => pick({ id: id(), kind: "page", path: threadPath(c) }),
  }))
  const persistent: Row[] = (agents.data ?? []).map((a) => ({
    value: "agent:" + a.name, label: a.name, note: "agent", icon: <AgentMark name={a.name} />,
    run: () => pick({ id: id(), kind: "page", path: "/agent/" + encodeURIComponent(a.name) }),
  }))
  const saved: Row[] = Object.entries(layouts).map(([title, tree]) => ({
    value: "layout:" + title, label: title, note: "saved layout", icon: <LayoutPanelLeftIcon />, run: () => restore(tree),
  }))
  const title = text.trim()
  const keep: Row[] = title ? [{
    value: "save", label: `${Object.hasOwn(layouts, title) ? "Update" : "Save"} layout “${title}”`, icon: <SaveIcon />,
    run: () => { save(title); type("") },
  }] : []
  const rows = choosing
    ? all.filter((p) => p.name.toLowerCase().includes(query)).map((p): Row => ({
      value: p.path, label: p.name, icon: <FolderIcon />, run: () => { setFolder(p.path); swap(false) },
    }))
    : [...things.filter(has), ...threads.filter(has).slice(0, query ? 12 : 5), ...persistent.filter(has), ...saved.filter(has), ...keep]

  return (
    <div className="mx-auto flex h-full w-full max-w-md flex-col px-3 pb-3">
      {/* A fresh list per step, so the first real choice is the selected one. */}
      <Command key={String(choosing)} shouldFilter={false} value={at || rows[0]?.value || ""} onValueChange={setAt} className="bg-transparent">
        <CommandInput autoFocus={active} value={text} onValueChange={type}
          aria-label={choosing ? "Choose a project" : "What goes here"} placeholder={choosing ? "Which project?" : "What goes here?"} />
        <CommandList className="max-h-none min-h-0 flex-1">
          {!choosing && !query && (
            <CommandItem value="project" onSelect={() => swap(true)} className="text-muted-foreground">
              <FolderIcon /> In {here}<CommandShortcut>change</CommandShortcut>
            </CommandItem>
          )}
          {rows.map((row) => (
            <CommandItem key={row.value} value={row.value} onSelect={row.run}>
              {row.icon} <span className="truncate">{row.label}</span>
              {row.note && <CommandShortcut className="shrink-0 tracking-normal">{row.note}</CommandShortcut>}
            </CommandItem>
          ))}
          {!rows.length && <p className="p-3 text-sm text-muted-foreground">Nothing found.</p>}
        </CommandList>
      </Command>
    </div>
  )
}
