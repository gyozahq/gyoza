import { useQuery } from "@tanstack/react-query"
import { BrainIcon, SproutIcon, BookOpenIcon, BotIcon, FolderIcon, GitPullRequestIcon, HouseIcon, InboxIcon, MessagesSquareIcon, SettingsIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { useNavigate } from "react-router"

import { projectPath, recent, threadPath, useProjects } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Command, CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
import { format, useBindings } from "@/app/shortcuts"
import { ago, chatTitle, gyoza, type Chat } from "@/lib/gyoza"

const PAGES = [
  ["/", "Home", HouseIcon, "newThread"], ["/needs", "Needs you", InboxIcon, ""], ["/pulls", "Pull requests", GitPullRequestIcon, ""], ["/threads", "Threads", MessagesSquareIcon, ""], ["/knowledge", "Knowledge", BookOpenIcon, ""], ["/memory", "Memory", BrainIcon, ""], ["/learning", "Learning", SproutIcon, ""],
  ["/agents", "Agents", BotIcon, ""], ["/settings", "Settings", SettingsIcon, "settings"],
] as const

/** Jump to a page, project or thread by name, or find a thread by what was said in it. */
export function Search({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const projects = useProjects()
  const navigate = useNavigate()
  const keys = useBindings()
  const [text, setText] = useState("")
  const [asked, setAsked] = useState("")
  const query = text.trim().toLowerCase()

  useEffect(() => {
    const timer = setTimeout(() => setAsked(query), 250)
    return () => clearTimeout(timer)
  }, [query])
  const inside = useQuery({ queryKey: ["search", asked], queryFn: () => gyoza.search(asked), enabled: open && asked.length >= 3 })

  const has = (s: string) => s.toLowerCase().includes(query)
  const names = new Map((projects.data ?? []).flatMap((p) => p.chats.map((c) => [c.id, p.name] as const)))
  const pages = PAGES.filter((p) => has(p[1]))
  const folders = (projects.data ?? []).filter((p) => has(p.name)).slice(0, 6)
  const threads = recent(projects.data)
    .filter((c) => !c.archived && (has(chatTitle(c.title)) || has(names.get(c.id) ?? "")))
    .slice(0, query ? 12 : 6)
  const said = (query === asked && asked.length >= 3 ? inside.data ?? [] : []).filter((f) => !threads.some((t) => t.id === f.id))
  const searching = query.length >= 3 && (query !== asked || inside.isFetching)

  const go = (to: string) => {
    onOpenChange(false)
    setText("")
    navigate(to)
  }
  const thread = (c: Chat, note?: string) => (
    <CommandItem key={c.id} value={c.id} onSelect={() => go(threadPath(c))}>
      <ToolLogo tool={c.tool} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{chatTitle(c.title)}</span>
        {note && <span className="truncate text-xs text-muted-foreground">{note}</span>}
      </span>
      <CommandShortcut>{ago(c.time)}</CommandShortcut>
    </CommandItem>
  )

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Find a page, project or thread" className="sm:max-w-xl">
      <Command shouldFilter={false}>
        <CommandInput placeholder="Search threads, projects and what was said" value={text} onValueChange={setText} />
        <CommandList className="max-h-96">
          {!!pages.length && (
            <CommandGroup heading="Pages">
              {pages.map(([to, name, Icon, key]) => (
                <CommandItem key={to} value={to} onSelect={() => go(to)}><Icon /> {name}{key ? <CommandShortcut>{format(keys[key])}</CommandShortcut> : null}</CommandItem>
              ))}
            </CommandGroup>
          )}
          {!!folders.length && (
            <CommandGroup heading="Projects">
              {folders.map((p) => <CommandItem key={p.path} value={p.path} onSelect={() => go(projectPath(p.path))}><FolderIcon /> {p.name}</CommandItem>)}
            </CommandGroup>
          )}
          {!!threads.length && <CommandGroup heading="Threads">{threads.map((c) => thread(c))}</CommandGroup>}
          {!!said.length && <CommandGroup heading="Said in a thread">{said.map((c) => thread(c, c.snippet))}</CommandGroup>}
          {searching ? <p className="p-3 text-sm text-muted-foreground">Searching inside threads…</p>
            : inside.isError && query === asked ? <p className="p-3 text-sm text-destructive">Gyoza could not search inside threads.</p>
              : !pages.length && !folders.length && !threads.length && !said.length && <p className="p-3 text-sm text-muted-foreground">Nothing found.</p>}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
