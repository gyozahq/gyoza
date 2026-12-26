import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { Rows, Section } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { gyoza, type SetupFile, type SetupHook, type SetupSide } from "@/lib/gyoza"

const GROUPS: { key: keyof SetupSide; title: string }[] = [
  { key: "instructions", title: "Instructions" },
  { key: "skills", title: "Skills" },
  { key: "subagents", title: "Subagents" },
  { key: "hooks", title: "Hooks" },
]

function FileRow({ file, about, onOpen }: { file: SetupFile; about?: string; onOpen: (file: SetupFile) => void }) {
  const canOpen = !!(file.folder && file.path)
  const body = (
    <ItemContent>
      <ItemTitle>{file.name}</ItemTitle>
      <ItemDescription>{about || file.shown}</ItemDescription>
    </ItemContent>
  )
  if (!canOpen) return <Item size="sm" className="rounded-none">{body}</Item>
  return (
    <Item size="sm" className="rounded-none" render={<button type="button" onClick={() => onOpen(file)} />}>
      {body}
    </Item>
  )
}

function Side({ title, side, showViewer, viewer, onOpen }: {
  title: string; side: SetupSide; showViewer: boolean; viewer: React.ReactNode; onOpen: (file: SetupFile) => void
}) {
  const empty = GROUPS.every((g) => !side[g.key].length)
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">{title}</p>
      {empty ? <p className="text-sm text-muted-foreground">Nothing loaded from this folder.</p> : GROUPS.map((g) => {
        const items = side[g.key]
        if (!items.length) return null
        return (
          <div key={g.key} className="flex flex-col gap-1.5">
            <p className="text-xs text-muted-foreground">{g.title}</p>
            <Rows>
              {items.map((item, i) => g.key === "hooks"
                ? <FileRow key={`${(item as SetupHook).event}:${item.shown}:${i}`} file={item}
                    about={`${(item as SetupHook).event}${(item as SetupHook).matcher ? ` · ${(item as SetupHook).matcher}` : ""} · ${item.shown}`}
                    onOpen={onOpen} />
                : <FileRow key={item.shown} file={item} onOpen={onOpen} />)}
            </Rows>
          </div>
        )
      })}
      {showViewer && viewer}
    </div>
  )
}

/** Instruction files, skills, subagents and hooks Claude and Codex load for this project. */
export function AgentSetup({ folder }: { folder: string }) {
  const setup = useQuery({ queryKey: ["agent-setup", folder], queryFn: () => gyoza.agentSetup(folder) })
  const [picked, setPicked] = useState<{ side: "claude" | "codex"; file: SetupFile } | null>(null)
  const [error, setError] = useState("")
  const file = useQuery({
    queryKey: ["file", picked?.file.folder, picked?.file.path],
    queryFn: () => gyoza.file(picked!.file.folder, picked!.file.path),
    enabled: !!picked?.file.folder && !!picked.file.path,
  })
  const open = (side: "claude" | "codex") => (item: SetupFile) => {
    setError("")
    setPicked({ side, file: item })
  }
  const viewer = picked && (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <p className="truncate font-mono text-xs text-muted-foreground">{picked.file.shown}</p>
        <Button variant="ghost" size="sm" onClick={() => {
          setError("")
          gyoza.openFile(picked.file.folder, picked.file.path).catch((problem) => setError(String(problem).replace(/^Error: /, "") || "Could not open that file."))
        }}>Open in your editor</Button>
      </div>
      {file.isPending ? <Skeleton className="h-24" /> : file.isError ? (
        <p className="text-sm text-destructive">Could not read that file.</p>
      ) : (
        <pre className="max-h-80 overflow-auto rounded-xl border bg-card p-3 font-mono text-xs leading-5 whitespace-pre-wrap">{file.data?.text || "This file is empty."}</pre>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
  return (
    <Section title="Agent setup">
      {setup.isPending ? <Skeleton className="h-24" /> : setup.isError ? (
        <p className="text-sm text-destructive">Gyoza could not read this project's agent setup.</p>
      ) : !setup.data ? (
        <Empty className="border">
          <EmptyHeader><EmptyTitle>No agent setup</EmptyTitle><EmptyDescription>Add a CLAUDE.md or AGENTS.md to this folder.</EmptyDescription></EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-6">
          <Side title="Claude Code" side={setup.data.claude} showViewer={picked?.side === "claude"} viewer={viewer} onOpen={open("claude")} />
          <Side title="Codex" side={setup.data.codex} showViewer={picked?.side === "codex"} viewer={viewer} onOpen={open("codex")} />
        </div>
      )}
    </Section>
  )
}
