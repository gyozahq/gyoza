import { FileIcon, FolderIcon } from "lucide-react"
import { useEffect, useRef } from "react"

import { Command, CommandEmpty, CommandItem, CommandList } from "@/components/ui/command"
import { cn } from "@/lib/utils"
import type { PickItem } from "@/app/autocomplete-logic"

/** A filtered list above or below a text box. Arrow keys, Enter, Tab and Esc are handled by the caller. */
export function Autocomplete({ items, index, empty, problem, loading, onPick, onIndex, className, maxHeight }: {
  items: PickItem[]
  index: number
  empty: string
  problem?: string
  loading?: boolean
  onPick: (item: PickItem) => void
  onIndex: (n: number) => void
  className?: string
  maxHeight?: number
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const keep = () => {
      const box = list.current, item = box?.querySelectorAll<HTMLElement>("[data-slot=command-item]")[index]
      if (!box || !item) return
      const br = box.getBoundingClientRect(), ir = item.getBoundingClientRect()
      if (ir.top < br.top) box.scrollTop -= br.top - ir.top
      else if (ir.bottom > br.bottom) box.scrollTop += ir.bottom - br.bottom
    }
    keep()
    const id = requestAnimationFrame(keep)
    return () => cancelAnimationFrame(id)
  }, [index, items, maxHeight])
  return (
    <div style={maxHeight ? { maxHeight } : undefined}
      className={cn("absolute z-20 w-full overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-sm", className)}>
      <Command shouldFilter={false} value={items[index]?.path ?? ""}>
        <CommandList ref={list} className="max-h-none" style={maxHeight ? { maxHeight } : undefined}>
          {problem ? <p className="px-3 py-2 text-sm text-destructive">{problem}</p>
            : loading ? <p className="px-3 py-2 text-sm text-muted-foreground">Looking through the folder…</p>
              : !items.length ? <CommandEmpty>{empty}</CommandEmpty>
                : items.map((it, n) => (
                  <CommandItem key={it.path} value={it.path} data-n={n} onMouseEnter={() => onIndex(n)}
                    onSelect={() => onPick(it)} className={n === index ? "bg-muted" : ""}>
                    {it.dir ? <FolderIcon /> : <FileIcon />}
                    <span className="truncate">{it.label ?? it.path}</span>
                  </CommandItem>
                ))}
        </CommandList>
      </Command>
    </div>
  )
}
