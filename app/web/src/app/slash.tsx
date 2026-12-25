import { useEffect, useState } from "react"

import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command"
import { gyoza, type Tool } from "@/lib/gyoza"

export type Slash = { name: string; about: string; kind: string; insert: string }

/** `/` at the start, still naming the command: no space yet. */
export const slashQuery = (text: string) => {
  const m = text.match(/^\/([^\s]*)$/)
  return m ? m[1].toLowerCase() : null
}

export function useSlash(folder: string, tool: Tool, draft: string) {
  const [all, setAll] = useState<Slash[]>([])
  const [pick, setPick] = useState(0)
  const [error, setError] = useState("")
  const [shut, setShut] = useState(false)
  const [loading, setLoading] = useState(false)
  const q = slashQuery(draft)
  const open = q !== null && !shut
  const rows = all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.insert.toLowerCase().includes(q))

  useEffect(() => {
    let gone = false
    setLoading(true)
    gyoza.commands(folder, tool).then(
      (list) => { if (!gone) { setAll(list); setError(""); setLoading(false) } },
      (e) => { if (!gone) { setError(String(e).replace(/^Error: /, "")); setLoading(false) } },
    )
    return () => { gone = true }
  }, [folder, tool])

  useEffect(() => { setPick(0); setShut(false) }, [q, tool, folder])

  return { open, rows, pick, setPick, error, setError, loading, close: () => setShut(true) }
}

export function SlashList({ rows, pick, loading, up, onPick }: {
  rows: Slash[]; pick: number; loading: boolean; up?: boolean; onPick: (row: Slash) => void
}) {
  const current = rows[pick]?.insert ?? ""
  return (
    <Command shouldFilter={false} value={current} className={`absolute z-10 h-auto max-h-72 w-full rounded-xl border bg-popover shadow-sm ${up ? "bottom-full mb-2" : "top-full mt-2"}`}>
      <CommandList className="max-h-72">
        <CommandEmpty>{loading ? "Loading commands" : "No matching command"}</CommandEmpty>
        <CommandGroup>
          {rows.map((row) => (
            <CommandItem key={`${row.kind}:${row.insert}`} value={row.insert} className="[&>svg]:hidden" onSelect={() => onPick(row)}>
              <span className="shrink-0">{row.insert}</span>
              <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{row.about}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
