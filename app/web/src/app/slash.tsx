import { useEffect, useState } from "react"

import { format, useBindings, type ActionId } from "@/app/shortcuts"
import { Command, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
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
  const q = slashQuery(draft)
  const rows = all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.insert.toLowerCase().includes(q))
  const open = q !== null && !shut && rows.length > 0 // anything else that starts with / is an ordinary message

  useEffect(() => {
    let gone = false
    gyoza.commands(folder, tool).then(
      (list) => { if (!gone) { setAll(list); setError("") } },
      (e) => { if (!gone) { setError(String(e).replace(/^Error: /, "")) } },
    )
    return () => { gone = true }
  }, [folder, tool])

  useEffect(() => { setPick(0); setShut(false) }, [q, tool, folder])

  return { open, rows, pick, setPick, error, setError, close: () => setShut(true) }
}

const SHORTCUTS: Record<string, ActionId> = { model: "modelMenu", access: "accessMenu", review: "changes" }

export function SlashList({ rows, pick, up, onPick }: {
  rows: Slash[]; pick: number; up?: boolean; onPick: (row: Slash) => void
}) {
  const keys = useBindings()
  const current = rows[pick]?.insert ?? ""
  return (
    <Command shouldFilter={false} value={current} className={`absolute z-10 h-auto max-h-72 w-full rounded-xl border bg-popover shadow-sm ${up ? "bottom-full mb-2" : "top-full mt-2"}`}>
      <CommandList className="max-h-72">
        <CommandGroup>
          {rows.map((row) => {
            const key = row.kind === "gyoza" ? SHORTCUTS[row.name] : undefined
            return (
              <CommandItem key={`${row.kind}:${row.insert}`} value={row.insert} className="[&>svg]:hidden" onSelect={() => onPick(row)}>
                <span className="shrink-0">{row.insert}</span>
                <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{row.about}</span>
                {key && <CommandShortcut className="ml-2">{format(keys[key])}</CommandShortcut>}
              </CommandItem>
            )
          })}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
