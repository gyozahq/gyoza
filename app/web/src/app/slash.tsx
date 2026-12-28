import { format, useBindings, type ActionId } from "@/app/shortcuts"
import type { Slash } from "@/app/slash-store"
import { Command, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"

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
