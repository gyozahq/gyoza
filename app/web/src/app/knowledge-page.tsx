import { useState } from "react"
import { useSearchParams } from "react-router"

import { filesIn, findFile, has, useLevels, whereName } from "@/app/knowledge/data"
import { Export } from "@/app/knowledge/export"
import { FileView } from "@/app/knowledge/file"
import { Chips, Find } from "@/app/knowledge/filter"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Tree } from "@/app/knowledge/tree"
import { Page } from "@/app/page"

/** How your agents do things: goals, domains and skills. */
export function KnowledgePage() {
  const levels = useLevels()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState("")
  const [where, setWhere] = useState("")
  const all = filesIn(levels.data ?? [])
  const scopes = [...new Set(all.map((f) => f.scope))]
  const found = all.filter((f) => (!where || f.scope === where) && has(`${f.name}\n${f.path}\n${f.content}`, query))
  const scope = params.get("scope") ?? "", path = params.get("path") ?? ""
  const chosen = scope && path ? findFile(levels.data ?? [], scope, path) : undefined
  const missing = !!(scope && path && levels.data && !chosen)
  const open = missing ? undefined : chosen && found.some((f) => f.key === chosen.key) ? chosen : found[0]

  return (
    <Page wide title="Knowledge" about="How your agents do things: your goals, what they know about each domain, and the skills they follow." action={<Export />}>
      <Loaded view={levels} what="your knowledge">
        {all.length ? (
          <>
            {scopes.length > 1 && <Chips label="Where it applies" value={where} onChange={setWhere}
              options={[{ id: "", name: "Everywhere", count: all.length }, ...scopes.map((s) => ({ id: s, name: whereName(s), count: all.filter((f) => f.scope === s).length }))]} />}
            <div className="grid h-[calc(100svh-13rem)] min-h-96 overflow-hidden rounded-3xl glass-card md:grid-cols-[20rem_minmax(0,1fr)]">
              <div className="flex min-h-0 flex-col gap-4 border-r p-3">
                <Find label="Search knowledge" value={query} onChange={setQuery} />
                <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
                  {found.length ? <Tree files={found} open={open} places={scopes.length > 1 && !where} onOpen={(f) => setParams({ scope: f.scope, path: f.path }, { replace: true })} />
                    : <p className="px-3 text-sm text-muted-foreground">Nothing matches.</p>}
                </div>
              </div>
              <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto p-7 scrollbar-thin">
                {missing ? <Nothing title="This file is gone" about="Pick another file on the left." /> : open && <FileView key={open.key} file={open} />}
              </div>
            </div>
          </>
        ) : <Nothing title="No knowledge yet" about="Run gyoza setup in a terminal, then chat as usual." />}
      </Loaded>
    </Page>
  )
}
