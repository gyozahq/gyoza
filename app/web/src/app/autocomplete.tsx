import { FileIcon, FolderIcon } from "lucide-react"
import { useEffect, useRef } from "react"

import { Command, CommandEmpty, CommandItem, CommandList } from "@/components/ui/command"
import { cn } from "@/lib/utils"

export type PickItem = { path: string; dir?: boolean; label?: string }

/** The `@query` or `/query` under the caret, if the trigger starts a word. */
export function triggerAt(text: string, caret: number, mark: string, atStart = false) {
  const left = text.slice(0, caret)
  if (atStart) {
    if (!left.startsWith(mark) || /\s/.test(left)) return null
    return { start: 0, query: left.slice(mark.length) }
  }
  const m = left.match(new RegExp(`(?:^|[\\s])\\${mark}([^\\s]*)$`))
  if (!m) return null
  return { start: caret - m[1].length - 1, query: m[1] }
}

/** Lower is a better match. Null means the path does not match. */
export function matchPath(path: string, query: string) {
  if (!query) return 0
  const p = path.toLowerCase(), q = query.toLowerCase()
  const base = p.slice(p.lastIndexOf("/") + 1)
  if (base === q) return 0
  if (base.startsWith(q)) return 1
  if (base.includes(q)) return 2
  if (p.includes(q)) return 3
  let i = 0
  for (const c of base) if (i < q.length && c === q[i]) i++
  return i === q.length ? 4 : null
}

export function rankItems(items: PickItem[], query: string, limit = 40) {
  const ranked = items
    .map((it) => ({ it, s: matchPath(it.path, query) }))
    .filter((x): x is { it: PickItem; s: number } => x.s !== null)
  const close = ranked.some((x) => x.s < 4) ? ranked.filter((x) => x.s < 4) : ranked
  return close
    .sort((a, b) => a.s - b.s || a.it.path.length - b.it.path.length || a.it.path.localeCompare(b.it.path))
    .slice(0, limit)
    .map((x) => x.it)
}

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
