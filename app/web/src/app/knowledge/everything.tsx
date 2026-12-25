import { useMutation } from "@tanstack/react-query"
import { ChevronRightIcon, SearchIcon } from "lucide-react"
import { useState } from "react"

import { useProjects } from "@/app/data"
import { entries, useLevels, why, type Entry } from "@/app/knowledge/data"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Reader } from "@/app/knowledge/reader"
import { Rows, Section } from "@/app/page"
import { ThreadList } from "@/app/thread-list"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { gyoza, type Chat, type Level, type Project } from "@/lib/gyoza"

type Group = { id: string; title: string; items: Entry[]; chats: Chat[] }

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

/** You first, then each project, then what the whole workspace shares. */
function groups(levels: Level[], projects: Project[]): Group[] {
  const all = projects.flatMap((p) => p.chats).sort((a, b) => b.time - a.time)
  const of = (...kinds: string[]) => levels.filter((l) => kinds.includes(l.scope.split(":")[0])).flatMap(entries)
  return [
    { id: "you", title: "You", items: of("person", "agent"), chats: all },
    ...levels.filter((l) => l.scope.startsWith("project:")).map((l) => ({
      id: l.scope, title: `Project ${l.scope.slice(8)}`, items: entries(l),
      chats: projects.filter((p) => slug(p.path.split("/").pop()!) === l.scope.slice(8)).flatMap((p) => p.chats),
    })),
    { id: "workspace", title: "Your workspace", items: of("org", "team"), chats: all },
  ]
}

const tag = (e: Entry) => [e.kind, e.scope.startsWith("team:") && `team ${e.scope.slice(5)}`,
  e.scope.startsWith("agent:") && (e.scope.endsWith("codex") ? "Codex only" : e.scope.endsWith("claude-code") ? "Claude Code only" : "one agent only")]
  .filter(Boolean).join(" · ")

function GroupView({ group, searching, open }: { group: Group; searching: boolean; open: (e: Entry) => void }) {
  const [more, setMore] = useState(false)
  const shown = searching || more ? group.items : group.items.slice(0, 8)
  return (
    <Section title={group.title}>
      {group.items.length ? (
        <Rows>
          {shown.map((e) => (
            <Item key={e.key} size="sm" className="cursor-pointer rounded-none text-left hover:bg-muted" render={<button type="button" onClick={() => open(e)} />}>
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-1 font-normal">{e.title}</ItemTitle>
                {e.about && e.about !== e.title && <ItemDescription className="line-clamp-1">{e.about}</ItemDescription>}
              </ItemContent>
              <ItemActions className="text-xs text-muted-foreground">
                {e.trying && <Badge variant="outline" className="text-muted-foreground">Being tried</Badge>}
                {tag(e)}
              </ItemActions>
            </Item>
          ))}
        </Rows>
      ) : <p className="text-sm text-muted-foreground">Nothing here yet. Add a sentence above, or keep chatting.</p>}
      {shown.length < group.items.length && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setMore(true)}>Show all {group.items.length}</Button>
      )}
      {!searching && !!group.chats.length && (
        <Collapsible>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground aria-expanded:[&>svg]:rotate-90" />}>
            <ChevronRightIcon /> Chats it learns from
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2"><ThreadList chats={group.chats.slice(0, 20)} /></CollapsibleContent>
        </Collapsible>
      )}
    </Section>
  )
}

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
  const projects = useProjects()
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState<Entry>()
  const q = query.trim().toLowerCase()
  const found = groups(levels.data ?? [], projects.data ?? [])
    .map((g) => ({ ...g, items: g.items.filter((e) => `${e.title}\n${e.text}`.toLowerCase().includes(q)) }))
    .filter((g) => !q || g.items.length)

  return (
    <Loaded view={levels} what="your knowledge">
      {levels.data?.length ? (
        <>
          <InputGroup>
            <InputGroupAddon><SearchIcon /></InputGroupAddon>
            <InputGroupInput aria-label="Search knowledge" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </InputGroup>
          <p className="text-sm text-muted-foreground">An agent uses what is under You, under the project it works in, and under Your workspace.</p>
          {found.map((g) =><GroupView key={g.id} group={g} searching={!!q} open={setOpen} />)}
          {!found.length && <Nothing title="No matches" about="Try fewer or different words." />}
          <Export />
        </>
      ) : <Nothing title="No knowledge yet" about="Run gyoza setup in a terminal, then chat as usual." />}
      <Reader entry={open} onClose={() => setOpen(undefined)} />
    </Loaded>
  )
}
