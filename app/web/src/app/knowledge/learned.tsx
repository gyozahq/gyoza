import { ChevronRightIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { findFile, nameOf, useLearning, useLevels, whereName } from "@/app/knowledge/data"
import { Lines } from "@/app/knowledge/diff"
import { From, Loaded, Nothing, Remove, Wrong } from "@/app/knowledge/parts"
import { Rows, Section } from "@/app/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Item, ItemContent, ItemTitle } from "@/components/ui/item"
import { ago, type Change, type Learning, type Level } from "@/lib/gyoza"

const VERB = { saved: "Updated", proposed: "Suggested a change to", deleted: "Removed", remembered: "Remembered" } as const

function fileHref(scope: string, path: string) {
  return `/knowledge?scope=${encodeURIComponent(scope)}&path=${encodeURIComponent(path)}`
}

/** What changed in the file, folded until asked for. */
function Seen({ before, after }: { before: string; after: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="ghost" size="xs" aria-expanded={open} className="-ml-2 text-muted-foreground" onClick={() => setOpen(!open)}>{open ? "Hide the change" : "See the change"}</Button>
      {open && <div className="w-full"><Lines before={before} after={after} /></div>}
    </div>
  )
}

function Entry({ change, levels }: { change: Change; levels: Level[] }) {
  const file = change.kind === "remembered" ? undefined : findFile(levels, change.scope, change.item)
  const trying = file?.status === "untested"
  const state = change.kind === "deleted" ? "Removed" : change.kind === "proposed" || trying ? "Still being tried" : file ? "In use" : undefined
  return (
    <Item size="sm" className="rounded-none">
      <ItemContent className="min-w-0 gap-2">
        <ItemTitle className="line-clamp-none w-full font-normal break-words">
          {VERB[change.kind]}{" "}
          {change.kind === "remembered" ? `“${change.item}”` : file
            ? <Link to={fileHref(change.scope, change.item)} className="font-medium underline-offset-4 hover:underline">{file.name}</Link>
            : <span className="font-medium">{nameOf(change.item)}</span>}
        </ItemTitle>
        {change.reason && <p className="text-sm text-muted-foreground">{change.reason}</p>}
        {change.before != null && change.after != null
          ? <Seen before={change.before} after={change.after} />
          : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {state && <Badge variant="outline" className={state === "In use" ? "text-good" : "text-muted-foreground"}>{state}</Badge>}
          <span>{ago(change.at)} · {whereName(change.scope)}</span>
          {(change.evidence ?? []).slice(0, 3).map((c) => <From key={c} chat={c} />)}
          <span className="ml-auto" />
          {trying && file && <Remove scope={change.scope} path={change.item} title={change.item} />}
          <Wrong about={change.reason || change.item} where={whereName(change.scope)} />
        </div>
      </ItemContent>
    </Item>
  )
}

/** Lessons as a history of files changed, then chats that were noticed but not yet a lesson. */
function history({ changes, noticed }: Learning) {
  const used = new Set(changes.flatMap((c) => c.evidence ?? []))
  return { changes, noticed: noticed.filter((n) => n.first && !used.has(n.chat)) }
}

export function Learned() {
  const learning = useLearning()
  const levels = useLevels()
  const [shown, setShown] = useState(20)
  const all = learning.data ? history(learning.data) : { changes: [], noticed: [] }
  const runs = [...(learning.data?.runs ?? [])].reverse()
  const empty = !all.changes.length && !all.noticed.length

  return (
    <Loaded view={learning} what="what Gyoza learned">
      {empty && <Nothing title="Nothing new in the last two weeks" about="Chat as usual. What Gyoza notices shows up here." />}
      {!!all.changes.length && (
        <Rows>
          {all.changes.slice(0, shown).map((c) => <Entry key={`${c.at}/${c.scope}/${c.item}`} change={c} levels={levels.data ?? []} />)}
        </Rows>
      )}
      {all.changes.length > shown && <Button variant="ghost" size="sm" className="self-center" onClick={() => setShown(shown + 20)}>Show older</Button>}
      {!!all.noticed.length && (
        <Section title="Noticed, not yet a lesson">
          <Rows>
            {all.noticed.map((n) => (
              <Item key={n.chat} size="sm" className="rounded-none">
                <ItemContent className="min-w-0 gap-1.5">
                  <ItemTitle className="line-clamp-none w-full font-normal break-words">{n.first}</ItemTitle>
                  <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                    <span>{ago(n.at)}</span>
                    <From chat={n.chat} />
                  </div>
                </ItemContent>
              </Item>
            ))}
          </Rows>
        </Section>
      )}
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
