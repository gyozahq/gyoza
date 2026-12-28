import { useState } from "react"
import { useSearchParams } from "react-router"

import { filesIn, findFile, has, useLevels } from "@/app/knowledge/data"
import { Export } from "@/app/knowledge/export"
import { FileView } from "@/app/knowledge/file"
import { Find } from "@/app/knowledge/filter"
import { Levels, NewTeam } from "@/app/knowledge/levels"
import { LEVELS, levelOf, type LevelId } from "@/app/knowledge/levels-data"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Tree } from "@/app/knowledge/tree"
import { LearningOff } from "@/app/learning-setup"
import { useLearningOn } from "@/app/learning-setup-store"
import { Page } from "@/app/page"
import { Button } from "@/components/ui/button"

/** How your agents do things: goals, domains and skills. */
export function KnowledgePage() {
  const on = useLearningOn().data?.on !== false
  const levels = useLevels()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState("")
  const [where, setWhere] = useState<LevelId | "">("")
  const [naming, setNaming] = useState(false)
  const all = filesIn(levels.data ?? [])
  const scopes = [...new Set(all.map((f) => f.scope))]
  const found = all.filter((f) => (!where || levelOf(f.scope) === where) && has(`${f.name}\n${f.path}\n${f.content}`, query))
  const scope = params.get("scope") ?? "", path = params.get("path") ?? ""
  const chosen = scope && path ? findFile(levels.data ?? [], scope, path) : undefined
  const missing = !!(scope && path && levels.data && !chosen)
  const open = missing ? undefined : chosen && found.some((f) => f.key === chosen.key) ? chosen : found[0]

  const level = LEVELS.find((l) => l.id === where)

  return (
    <Page wide title="Knowledge" about="How your agents do things: your goals, what they know about each domain, and the skills they follow." action={on ? <Export /> : undefined}>
      <LearningOff />
      {on && <Loaded view={levels} what="your knowledge">
        {all.length ? (
          <>
            <Levels value={where} onChange={setWhere} counts={(id) => all.filter((f) => levelOf(f.scope) === id).length} />
            {level && !all.some((f) => levelOf(f.scope) === where) ? (
              <div className="rounded-3xl py-20 glass-card">
                <Nothing title="Nothing here yet" about={level.empty} />
                {where === "team" && <p className="mt-4 text-center"><Button variant="outline" size="sm" onClick={() => setNaming(true)}>New team</Button></p>}
              </div>
            ) : <div className="grid h-[calc(100svh-22rem)] min-h-96 overflow-hidden rounded-3xl glass-card md:grid-cols-[20rem_minmax(0,1fr)] max-md:h-auto max-md:min-h-0">
              <div className="flex min-h-0 flex-col gap-4 border-r p-3 max-md:max-h-80 max-md:border-r-0 max-md:border-b">
                <Find label="Search knowledge" value={query} onChange={setQuery} />
                <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
                  {found.length ? <Tree files={found} open={open} places={scopes.length > 1 && !where} onOpen={(f) => setParams({ scope: f.scope, path: f.path }, { replace: true })} />
                    : <p className="px-3 text-sm text-muted-foreground">Nothing matches.</p>}
                </div>
              </div>
              <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto p-7 scrollbar-thin max-md:p-4">
                {missing ? <Nothing title="This file is gone" about="Pick another file on the left." /> : open && <FileView key={open.key} file={open} />}
              </div>
            </div>}
            <NewTeam open={naming} onOpenChange={setNaming} />
          </>
        ) : <Nothing title="No knowledge yet" about="Chat as usual, and what your agents learn shows up here." />}
      </Loaded>}
    </Page>
  )
}
