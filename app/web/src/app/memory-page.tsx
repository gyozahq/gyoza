import { useState } from "react"

import { Add } from "@/app/knowledge/add"
import { has, MEMORIES, memoriesIn, useLevels, whereName, type Memory } from "@/app/knowledge/data"
import { Chips, Find } from "@/app/knowledge/filter"
import { Levels } from "@/app/knowledge/levels"
import { levelOf, type LevelId } from "@/app/knowledge/levels-data"
import { From, Loaded, Nothing, Wrong } from "@/app/knowledge/parts"
import { LearningOff } from "@/app/learning-setup"
import { useLearningOn } from "@/app/learning-setup-store"
import { Page, Section } from "@/app/page"

/** The words that were searched for, marked in the text. */
function Marked({ text, query }: { text: string; query: string }) {
  const words = query.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  if (!words.length) return text
  return text.split(new RegExp(`(${words.join("|")})`, "gi")).map((bit, n) => (n % 2 ? <mark key={n} className="rounded-sm bg-yuzu/35 text-foreground">{bit}</mark> : bit))
}

function Card({ memory: m, query, place }: { memory: Memory; query: string; place: boolean }) {
  return (
    <li className="group/memory relative mb-3 flex break-inside-avoid flex-col gap-2 rounded-2xl p-4 glass-card">
      <p className="text-[0.9375rem] leading-relaxed break-words"><Marked text={m.text} query={query} /></p>
      {m.more && <p className="text-sm leading-relaxed whitespace-pre-line text-muted-foreground"><Marked text={m.more} query={query} /></p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {(place || m.at) && <span>{[place && whereName(m.scope), m.at].filter(Boolean).join(" · ")}</span>}
        {m.evidence.slice(0, 2).map((c) => <From key={c} chat={c} />)}
        <span className="absolute right-3 bottom-2.5 has-[form]:static has-[form]:w-full opacity-0 has-[form]:opacity-100 group-focus-within/memory:opacity-100 group-hover/memory:opacity-100 max-md:static max-md:opacity-100 pointer-coarse:static pointer-coarse:opacity-100"><Wrong about={m.text} where={whereName(m.scope)} /></span>
      </div>
    </li>
  )
}

/** What your agents remember about you and past work, as one searchable list. */
export function MemoryPage() {
  const on = useLearningOn().data?.on !== false
  const levels = useLevels()
  const [query, setQuery] = useState("")
  const [kind, setKind] = useState("")
  const [where, setWhere] = useState<LevelId | "">("")
  const all = memoriesIn(levels.data ?? [])
  const matching = all.filter((m) => (!where || levelOf(m.scope) === where) && has(`${m.text}\n${m.more ?? ""}\n${whereName(m.scope)}`, query))
  const places = new Set(all.map((m) => m.scope)).size
  const shown = MEMORIES.filter((k) => !kind || k === kind).map((k) => ({ kind: k, list: matching.filter((m) => m.kind === k) })).filter((g) => g.list.length)

  return (
    <Page wide title="Memory" about="What your agents remember about you and past work.">
      <LearningOff />
      {on && <Loaded view={levels} what="your memory">
        <Levels value={where} onChange={setWhere} counts={(id) => all.filter((m) => levelOf(m.scope) === id).length} />
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-3">
            <Find label="Search memory" value={query} onChange={setQuery} className="min-w-64 flex-1" />
            <Add />
          </div>
          {all.length > 0 && <Chips label="Kind of memory" value={kind} onChange={setKind}
            options={[{ id: "", name: "All", count: matching.length }, ...MEMORIES.map((k) => ({ id: k as string, name: k as string, count: matching.filter((m) => m.kind === k).length }))
              .filter((o) => all.some((m) => m.kind === o.id))]} />}
        </div>
        {shown.map((g) => (
          <Section key={g.kind} title={g.kind}>
            <ul className="gap-3 lg:columns-2">{g.list.map((m) => <Card key={m.key} memory={m} query={query} place={places > 1} />)}</ul>
          </Section>
        ))}
        {!shown.length && (all.length ? <Nothing title={query ? "Nothing matches" : "Nothing remembered here yet"} about={query ? "Try fewer words, or another kind of memory." : "Agents remember most things about you. Wider levels fill up as teams work together."} />
          : <Nothing title="Nothing remembered yet" about="Chat as usual, or add something above." />)}
      </Loaded>}
    </Page>
  )
}
