import { usePaneFocus } from "@/app/pane-focus"
import { useEffect, useRef } from "react"

import { useEscape } from "@/app/shortcuts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Hit } from "@/lib/find"

type Props = {
  query: string
  hits: Hit[]
  at: number
  onQuery: (q: string) => void
  onStep: (dir: number) => void
  onClose: () => void
}

/** Find bar for the open thread: query, match count, next/previous, Esc to close. */
export function ThreadFind({ query, hits, at, onQuery, onStep, onClose }: Props) {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { box.current?.focus() }, [])
  useEscape(usePaneFocus(), onClose)
  const label = !query.trim() ? "" : hits.length ? `${at + 1} of ${hits.length}` : "No matches"
  return (
    <div className="flex items-center gap-1">
      <Input
        ref={box}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); onStep(e.shiftKey ? -1 : 1) }
          if (e.key === "Escape") { e.preventDefault(); onClose() }
        }}
        placeholder="Find in thread"
        aria-label="Find in thread"
        className="h-7 w-40"
        autoComplete="off"
        spellCheck={false}
      />
      <span className="min-w-16 text-xs tabular-nums text-muted-foreground">{label}</span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Previous match" onClick={() => onStep(-1)}>↑</Button>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Next match" onClick={() => onStep(1)}>↓</Button>
      <Button type="button" variant="ghost" size="xs" onClick={onClose}>Esc</Button>
    </div>
  )
}
