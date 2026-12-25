import { useMutation } from "@tanstack/react-query"
import { SearchIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { useSearchParams } from "react-router"

import { findFile, groups, useLevels, why, type TreeFile } from "@/app/knowledge/data"
import { FileView } from "@/app/knowledge/file"
import { MemoryView } from "@/app/knowledge/memory"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Tree } from "@/app/knowledge/tree"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"

function Export() {
  const save = useMutation({ mutationFn: gyoza.exportKnowledge })
  const reveal = useMutation({ mutationFn: gyoza.reveal })
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <Button variant="outline" size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
        {save.isPending && <Spinner />} Export everything
      </Button>
      {save.data && <span className="min-w-0 break-all">Saved as plain files to {save.data.path}</span>}
      {save.data && <Button variant="ghost" size="sm" onClick={() => reveal.mutate(save.data.path)}>Open folder</Button>}
      {(save.isError || reveal.isError) && (
        <span className="text-destructive" title={why(save.error ?? reveal.error)}>Could not {save.isError ? "export" : "open the folder"}.</span>
      )}
    </div>
  )
}

export function Everything() {
  const levels = useLevels()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState("")
  const q = query.trim().toLowerCase()
  const all = groups(levels.data ?? [])
  const found = all
    .map((g) => ({ ...g, files: g.files.filter((f) => `${f.path}\n${f.content}`.toLowerCase().includes(q)) }))
    .filter((g) => !q || g.files.length)
  const scope = params.get("scope") ?? ""
  const path = params.get("path") ?? ""
  const listed = found.flatMap((g) => g.files)
  const chosen = scope && path ? findFile(levels.data ?? [], scope, path) : undefined
  const missing = !!(scope && path && levels.data && !chosen)
  const open = chosen ?? (!path ? listed[0] : undefined)
  const pick = (file: TreeFile) => setParams({ tab: "everything", scope: file.scope, path: file.path }, { replace: true })
  const level = open && (levels.data ?? []).find((l) => l.scope === open.scope)

  useEffect(() => {
    if (open && !path) setParams({ tab: "everything", scope: open.scope, path: open.path }, { replace: true })
  }, [open, path, setParams])

  return (
    <Loaded view={levels} what="your knowledge">
      {levels.data?.length ? (
        <>
          <InputGroup>
            <InputGroupAddon><SearchIcon /></InputGroupAddon>
            <InputGroupInput aria-label="Search knowledge" placeholder="Search files" value={query} onChange={(e) => setQuery(e.target.value)} />
          </InputGroup>
          <p className="text-sm text-muted-foreground">These are the files agents read. Memory is the JSON beside them.</p>
          {found.length ? (
            <div className="grid min-h-[32rem] gap-6 md:grid-cols-[16rem_minmax(0,1fr)]">
              <div className="min-h-0 overflow-y-auto rounded-xl border bg-card p-2 scrollbar-thin">
                <Tree groups={found} open={open} onOpen={pick} />
              </div>
              <div className="min-h-0 min-w-0">
                {missing && <Nothing title="This file is gone" about="Pick another file on the left." />}
                {!missing && open && level
                  ? open.memory ? <MemoryView key={open.key} file={open} level={level} /> : <FileView key={open.key} file={open} />
                  : !missing && <Nothing title="Pick a file" about="Choose a file on the left to read what an agent reads." />}
              </div>
            </div>
          ) : <Nothing title="No matches" about="Try fewer or different words." />}
          <Export />
        </>
      ) : <Nothing title="No knowledge yet" about="Run gyoza setup in a terminal, then chat as usual." />}
    </Loaded>
  )
}
