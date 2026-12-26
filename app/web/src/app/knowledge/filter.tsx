import { SearchIcon } from "lucide-react"

import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { cn } from "@/lib/utils"

export function Find({ label, value, onChange, className }: { label: string; value: string; onChange: (text: string) => void; className?: string }) {
  return (
    <InputGroup className={cn("h-10 rounded-xl", className)}>
      <InputGroupAddon><SearchIcon /></InputGroupAddon>
      <InputGroupInput aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </InputGroup>
  )
}

/** One choice out of a few, with how many each holds. */
export function Chips({ label, options, value, onChange }: { label: string; options: { id: string; name: string; count: number }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}
          className={cn("rounded-full px-3 py-1 text-sm transition-colors", value === o.id ? "bg-foreground text-background" : "bg-muted text-muted-foreground hover:text-foreground")}>
          {o.name} <span className="tabular-nums opacity-60">{o.count}</span>
        </button>
      ))}
    </div>
  )
}
