import { FolderIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { recent, useAgents, usePlans, useProjects } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { useEscape } from "@/app/shortcuts"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { threadKey, update } from "@/app/thread-store"
import { chatTitle, desktop } from "@/lib/gyoza"
import { picks, type Pick } from "@/lib/pick"
import type { Pane } from "@/lib/layout"

const needsFolder = (item: Pick) => item.kind === "terminal" || item.kind === "chat" || item.kind === "changes" || item.kind === "file"

/** The empty half: pick a project, then what to open there. */
export function PanePick({ folder, pick, setFolder, close }: {
  folder: string
  pick: (pane: Pane) => void
  setFolder: (folder: string) => void
  close: () => void
}) {
  const projects = useProjects()
  const agents = useAgents()
  const plans = usePlans()
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const box = useRef<HTMLDivElement>(null)
  useEscape(true, close)
  useEffect(() => { box.current?.querySelector("input")?.focus() }, [])

  const items = picks({
    desktop,
    plans: plans.data ?? [],
    threads: recent(projects.data).filter((c) => !c.archived).map((c) => ({ id: c.id, title: chatTitle(c.title) })),
    agents: agents.data ?? [],
    query,
  })
  const places = (projects.data ?? []).map((p) => ({ value: p.path, label: p.name }))
  const project = projects.data?.find((p) => p.path === folder)

  const open = (item: Pick) => {
    if (needsFolder(item) && !folder) {
      setError("Pick a project first.")
      return
    }
    setError("")
    const id = crypto.randomUUID()
    if (item.kind === "terminal") pick({ id, kind: "terminal", folder })
    else if (item.kind === "changes") pick({ id, kind: "changes", folder })
    else if (item.kind === "file") pick({ id, kind: "file", folder })
    else if (item.kind === "chat") {
      const chat = "new:" + id
      update(threadKey(chat), { folder, tool: item.tool, settings: { tool: item.tool } })
      pick({ id, kind: "page", path: "/thread/" + encodeURIComponent(chat), folder })
    }
    else if (item.kind === "thread") pick({ id, kind: "page", path: item.path })
    else if (item.kind === "agent") pick({ id, kind: "page", path: "/agent/" + encodeURIComponent(item.name) })
  }

  return (
    <div ref={box} className="flex h-full min-h-0 flex-col px-3 pb-3" data-empty-pane=""
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close() } }}>
      <Select items={places} value={folder || null} onValueChange={(value) => { if (value) { setFolder(value); setError("") } }}>
        <SelectTrigger aria-label="Project" className="mb-2 w-full">
          <FolderIcon />
          <SelectValue placeholder="Project">{project?.name ?? (folder ? folder.split("/").pop() : "Project")}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <Command shouldFilter={false} className="min-h-0 flex-1 rounded-none bg-transparent p-0">
        <CommandInput placeholder="Terminal, chat, or a thread" value={query} onValueChange={setQuery} />
        <CommandList className="max-h-none flex-1">
          {items.map((item) => (
            <CommandItem key={item.id} value={item.id} onSelect={() => open(item)}>
              {item.kind === "chat" && <ToolLogo tool={item.tool} />}
              <span className="truncate">{item.title}</span>
            </CommandItem>
          ))}
          <CommandEmpty>Nothing matches.</CommandEmpty>
        </CommandList>
      </Command>
      {plans.isError && <p className="pt-2 text-sm text-destructive">Gyoza could not read which agents are installed.</p>}
      {error && <p className="pt-2 text-sm text-destructive">{error}</p>}
    </div>
  )
}
