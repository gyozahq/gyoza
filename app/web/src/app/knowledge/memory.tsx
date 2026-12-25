import { useState } from "react"

import { whereName, type TreeFile } from "@/app/knowledge/data"
import { From } from "@/app/knowledge/parts"
import { FileMeta } from "@/app/knowledge/tree"
import { Rows, Section } from "@/app/page"
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Switch } from "@/components/ui/switch"
import type { Level } from "@/lib/gyoza"

function Evidence({ ids }: { ids?: string[] }) {
  if (!ids?.length) return <span className="text-xs text-muted-foreground">No chat recorded.</span>
  return <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">From {ids.map((id) => <From key={id} chat={id} />)}</span>
}

function Record({ title, about, evidence }: { title: string; about?: string; evidence?: string[] }) {
  return (
    <Item size="sm" className="rounded-none">
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="line-clamp-none w-full font-normal break-words">{title}</ItemTitle>
        {about && <ItemDescription className="line-clamp-none">{about}</ItemDescription>}
        <Evidence ids={evidence} />
      </ItemContent>
    </Item>
  )
}

/** Memory as the records it stores, or the raw JSON. */
export function MemoryView({ file, level }: { file: TreeFile; level: Level }) {
  const [raw, setRaw] = useState(false)
  const mem = level.memory
  const prefs = mem.profile.preferences ?? []
  const context = mem.profile.context ?? []
  return (
    <article className="flex min-h-0 flex-1 flex-col gap-4">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate font-mono text-sm">{file.path}</h2>
            <p className="text-xs text-muted-foreground">{whereName(file.scope)}</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Raw JSON
            <Switch size="sm" aria-label="Show raw JSON" checked={raw} onCheckedChange={setRaw} />
          </label>
        </div>
        <FileMeta file={file} />
      </header>
      {raw ? (
        <pre className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-5 whitespace-pre-wrap scrollbar-thin">{file.content}</pre>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto scrollbar-thin">
          <Section title="Preferences">
            {prefs.length ? <Rows>{prefs.map((p, n) => <Record key={n} title={p} />)}</Rows>
              : <p className="text-sm text-muted-foreground">No preferences yet.</p>}
          </Section>
          {!!context.length && (
            <Section title="Context">
              <Rows>{context.map((p, n) => <Record key={n} title={p} />)}</Rows>
            </Section>
          )}
          <Section title="Facts">
            {mem.facts.length ? <Rows>{mem.facts.map((f, n) => <Record key={f.id ?? n} title={f.content} evidence={f.evidence} />)}</Rows>
              : <p className="text-sm text-muted-foreground">No facts yet.</p>}
          </Section>
          <Section title="Past sessions">
            {mem.episodes.length ? (
              <Rows>
                {mem.episodes.map((e, n) => (
                  <Record key={e.id ?? n} title={e.situation} about={`Tried: ${e.tried} · Result: ${e.outcome}`} evidence={e.evidence} />
                ))}
              </Rows>
            ) : <p className="text-sm text-muted-foreground">No past sessions yet.</p>}
          </Section>
          <Section title="Notes">
            {mem.notes.length ? (
              <Rows>
                {mem.notes.map((x, n) => (
                  <Record key={x.id ?? n} title={x.text} about={[x.by, x.at].filter(Boolean).join(" · ")} evidence={x.evidence} />
                ))}
              </Rows>
            ) : <p className="text-sm text-muted-foreground">No notes waiting to be folded in.</p>}
          </Section>
        </div>
      )}
    </article>
  )
}
