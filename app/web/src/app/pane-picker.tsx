import { DiffIcon, FileIcon, FolderIcon, LayoutPanelLeftIcon, SaveIcon, SquareTerminalIcon } from "lucide-react"
import { useState } from "react"

import { recent, threadPath, useAgents, usePlans, useProjects } from "@/app/data"
import { AgentMark, ToolLogo } from "@/app/marks"
import { usePaneFocus } from "@/app/pane-focus"
import { useEscape } from "@/app/shortcuts"
import { update } from "@/app/thread-store"
import { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
import { chatTitle, desktop, type Tool } from "@/lib/gyoza"
import { rank } from "@/lib/find"
import type { Pane, Tree } from "@/lib/layout"

type Row = { value: string; label: string; icon: React.ReactNode; note?: string; run: () => void }

/** The new half of a cut: a few large choices, then recent threads. Typing turns it into one ranked list. */
export function PanePicker({ pane, layouts, pick, restore, save, close, several }: {
  pane: Extract<Pane, { kind: "empty" }>
  layouts: Record<string, Tree>
  pick: (pane: Pane) => void
  restore: (tree: Tree) => void
  save: (name: string) => void
  close: () => void
  /** The screen holds more than one pane besides this one, so it is worth saving. */
  several: boolean
}) {
  const active = usePaneFocus()
  const projects = useProjects()
  const plans = usePlans()
  const agents = useAgents()
  const [folder, setFolder] = useState(pane.folder)
  const [choosing, choose] = useState(false)
  const [text, setText] = useState("")
  const [at, setAt] = useState("")
  const query = text.trim()
  const type = (next: string) => { setText(next); setAt("") }
  const swap = (on: boolean) => { choose(on); type("") }
  useEscape(active, () => (choosing ? swap(false) : close()))

  const all = projects.data ?? []
  const names = new Map(all.flatMap((p) => p.chats.map((c) => [c.id, p.name] as const)))
  const here = all.find((p) => p.path === folder || p.chats.some((c) => c.cwd === folder))?.name
    ?? folder.split("/").pop() ?? ""
  const id = () => crypto.randomUUID()
  const best = (rows: Row[]) => rows.map((row) => ({ row, at: rank(query, row.label, row.note) }))
    .filter((x) => x.at >= 0).sort((a, b) => a.at - b.at).map((x) => x.row)

  const chat = (tool: Tool, name: string): Row => ({
    value: "new:" + tool, label: name, icon: <ToolLogo tool={tool} />,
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
  // Saving is offered only for text that finds nothing.
  const found = query ? best([...things, ...best(threads).slice(0, 12), ...persistent, ...saved]) : []
  const keep: Row[] = query && !found.length && several ? [{
    value: "save", label: `Save layout “${query}”`, icon: <SaveIcon />, run: () => { save(query); type("") },
  }] : []
  const groups = [
    { heading: "Recent threads", rows: threads.slice(0, 5) },
    { heading: "Agents", rows: persistent },
    { heading: "Saved layouts", rows: saved },
  ].filter((g) => g.rows.length)
  const projectRows = choosing ? best(all.map((p): Row => ({
    value: p.path, label: p.name, icon: <FolderIcon />, run: () => { setFolder(p.path); swap(false) },
  }))) : []
  const list = choosing ? projectRows : query ? [...found, ...keep] : []
  const searching = choosing || !!query
  const first = searching ? list[0] : things[0]
  const item = (row: Row) => (
    <CommandItem key={row.value} value={row.value} onSelect={row.run}>
      {row.icon} <span className="truncate">{row.label}</span>
      {row.note && <CommandShortcut className="shrink-0 tracking-normal">{row.note}</CommandShortcut>}
    </CommandItem>
  )

  return (
    <div className="mx-auto flex h-full w-full max-w-md flex-col px-3 pb-3">
      {/* A fresh list per step, so the first real choice is the selected one. */}
      <Command key={String(choosing)} shouldFilter={false} value={at || first?.value || ""} onValueChange={setAt} className="bg-transparent">
        <CommandInput autoFocus={active} value={text} onValueChange={type}
          aria-label={choosing ? "Choose a project" : "Search"} placeholder={choosing ? "Which project?" : "Search"} />
        <CommandList className="max-h-none min-h-0 flex-1">
          {searching ? (
            <>
              {list.map(item)}
              {!list.length && <p className="p-3 text-sm text-muted-foreground">Nothing found.</p>}
            </>
          ) : (
            <>
              <CommandItem value="project" onSelect={() => swap(true)} className="text-muted-foreground">
                <FolderIcon /> In {here}<CommandShortcut>change</CommandShortcut>
              </CommandItem>
              <div className="grid grid-cols-3 gap-2 p-1">
                {things.map((row) => (
                  <CommandItem key={row.value} value={row.value} onSelect={row.run}
                    className="min-w-0 flex-col justify-center gap-2 rounded-xl! border px-1 py-4 text-center [&>[aria-label]]:size-6! [&>svg]:size-6! [&>svg:last-child]:hidden">
                    {row.icon}<span className="max-w-full truncate">{row.label}</span>
                  </CommandItem>
                ))}
              </div>
              {groups.map((g) => <CommandGroup key={g.heading} heading={g.heading}>{g.rows.map(item)}</CommandGroup>)}
            </>
          )}
        </CommandList>
      </Command>
    </div>
  )
}
