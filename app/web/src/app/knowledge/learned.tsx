import { ChevronRightIcon } from "lucide-react"
import { useState } from "react"

import { fileTitle, useLearning, useLevels, whereName } from "@/app/knowledge/data"
import { From, Loaded, Nothing, Remove, Wrong } from "@/app/knowledge/parts"
import { Rows, Section } from "@/app/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Item, ItemContent, ItemTitle } from "@/components/ui/item"
import { ago, type Change, type Learning, type Level } from "@/lib/gyoza"

type Lesson = {
  key: string; at: number; text: string; state?: "In use" | "Still being tried" | "Removed" | "Noticed"
  where?: string; chats: string[]; remove?: { scope: string; path: string; title: string }
}

const VERB = { saved: "Updated", proposed: "Suggested a change to", deleted: "Removed" } as const

function fromChange(c: Change, levels: Level[]): Lesson {
  const base = { key: `${c.at}/${c.scope}/${c.item}`, at: c.at, where: whereName(c.scope), chats: c.evidence ?? [] }
  if (c.kind === "remembered") return { ...base, text: c.item, state: "In use" }
  const file = levels.find((l) => l.scope === c.scope)?.files.find((f) => f.path === c.item)
  const title = fileTitle(c.item)
  const trying = file?.status === "untested"
  return {
    ...base,
    text: c.reason || `${VERB[c.kind]} “${title}”.`,
    state: c.kind === "deleted" ? "Removed" : c.kind === "proposed" || trying ? "Still being tried" : file ? "In use" : undefined,
    remove: trying ? { scope: c.scope, path: c.item, title } : undefined,
  }
}

/** Lessons, then the things noticed in chats that are not a lesson yet, newest first. */
function lessons({ changes, noticed }: Learning, levels: Level[]): Lesson[] {
  const used = new Set(changes.flatMap((c) => c.evidence ?? []))
  return [
    ...changes.map((c) => fromChange(c, levels)),
    ...noticed.filter((n) => n.first && !used.has(n.chat)).map((n) => ({
      key: `noticed/${n.chat}`, at: n.at, text: n.first, state: "Noticed" as const, chats: [n.chat],
    })),
  ].sort((a, b) => b.at - a.at)
}

export function Learned() {
  const learning = useLearning()
  const levels = useLevels()
  const [shown, setShown] = useState(20)
  const all = learning.data ? lessons(learning.data, levels.data ?? []) : []
  const runs = [...(learning.data?.runs ?? [])].reverse()

  return (
    <Loaded view={learning} what="what Gyoza learned">
      {!all.length && <Nothing title="Nothing new in the last two weeks" about="Chat as usual. What Gyoza notices shows up here." />}
      {!!all.length && (
        <Rows>
          {all.slice(0, shown).map((l) => (
            <Item key={l.key} size="sm" className="rounded-none">
              <ItemContent className="min-w-0 gap-1.5">
                <ItemTitle className="line-clamp-none w-full font-normal break-words">{l.text}</ItemTitle>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {l.state && <Badge variant="outline" className={l.state === "In use" ? "text-good" : "text-muted-foreground"}>{l.state}</Badge>}
                  <span>{ago(l.at)}{l.where && ` · ${l.where}`}</span>
                  {l.chats.slice(0, 3).map((c) => <From key={c} chat={c} />)}
                  <span className="ml-auto" />
                  {l.remove && <Remove {...l.remove} />}
                  <Wrong about={l.text} where={l.where ?? "chat"} />
                </div>
              </ItemContent>
            </Item>
          ))}
        </Rows>
      )}
      {all.length > shown && <Button variant="ghost" size="sm" className="self-center" onClick={() => setShown(shown + 20)}>Show older</Button>}
      {!!runs.length && (
        <Collapsible>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground aria-expanded:[&>svg]:rotate-90" />}>
            <ChevronRightIcon /> When Gyoza last looked
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">
            <Section title="Recent checks">
              <Rows>
                {runs.map((r, n) => (
                  <Item key={n} size="sm" className="rounded-none" title={r.last}>
                    <ItemContent><ItemTitle className="font-normal">{r.kind === "nightly" ? "Night check" : "Day check"}</ItemTitle></ItemContent>
                    <span className="text-xs text-muted-foreground">{r.when}</span>
                  </Item>
                ))}
              </Rows>
            </Section>
          </CollapsibleContent>
        </Collapsible>
      )}
    </Loaded>
  )
}
