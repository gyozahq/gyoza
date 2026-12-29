import { useQuery } from "@tanstack/react-query"
import {
  ArrowRightLeftIcon, BookOpenIcon, BotIcon, BrainIcon, EyeIcon, FolderIcon, FolderPlusIcon, GitPullRequestIcon, InboxIcon, MessagesSquareIcon,
  MessageSquarePlusIcon, SettingsIcon, SmartphoneIcon, SproutIcon, SquareArrowOutUpRightIcon, SunMoonIcon,
} from "lucide-react"
import { useEffect, useState } from "react"
import { useLocation, useNavigate } from "react-router"

import { AddProject } from "@/app/add-project"
import { HandoffDialog } from "@/app/thread-handoff"
import { NewAgentDialog } from "@/app/agents/new-agent-dialog"
import { projectPath, recent, threadPath, usePlans, useProjects } from "@/app/data"
import { useLearningToggle } from "@/app/learning-setup-store"
import { ToolLogo } from "@/app/marks"
import { filterPalette, paletteCommands, type PaletteCommand } from "@/app/palette"
import { PAGE_PATHS } from "@/app/pages-routes"
import { usePrWatch, usePullStatus } from "@/app/pull"
import { PairDialog } from "@/app/settings/devices"
import { format, useBindings } from "@/app/shortcuts"
import { accessFor, currentThreadId, threadKey, useThreadState } from "@/app/thread-store"
import { Command, CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
import { ago, chatTitle, desktop, gyoza, openLink, type Chat, type Tool } from "@/lib/gyoza"
import { isPaired } from "@/lib/phone"
import { toggleTheme } from "@/lib/theme"

const ICONS: Record<string, typeof BookOpenIcon> = {
  newChat: MessageSquarePlusIcon, newAgent: BotIcon, addProject: FolderPlusIcon, showCode: SmartphoneIcon, toggleTheme: SunMoonIcon,
  startLearning: SproutIcon, stopLearning: SproutIcon, openPr: GitPullRequestIcon, watchPr: EyeIcon, openEditor: SquareArrowOutUpRightIcon,
  needs: InboxIcon, threads: MessagesSquareIcon, knowledge: BookOpenIcon, memory: BrainIcon, learning: SproutIcon, agents: BotIcon, pulls: GitPullRequestIcon,
}

function Icon({ id }: { id: string }) {
  if (id.startsWith("newAgent:")) return <BotIcon />
  if (id.startsWith("handoff:")) return <ArrowRightLeftIcon />
  if (id.startsWith("settings:")) return <SettingsIcon />
  const Chosen = ICONS[id] ?? SettingsIcon
  return <Chosen />
}

/** Jump to a page, project or thread by name, run any action, or find a thread by what was said in it. */
export function Search({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const projects = useProjects()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const keys = useBindings()
  const [text, setText] = useState("")
  const [asked, setAsked] = useState("")
  const [adding, setAdding] = useState(false)
  const [agent, setAgent] = useState(false)
  const [pairing, setPairing] = useState(false)
  const [problem, setProblem] = useState("")
  const [busy, setBusy] = useState(false)
  const query = text.trim().toLowerCase()

  useEffect(() => {
    const timer = setTimeout(() => setAsked(query), 250)
    return () => clearTimeout(timer)
  }, [query])
  const inside = useQuery({ queryKey: ["search", asked], queryFn: () => gyoza.search(asked), enabled: open && asked.length >= 3 })

  const mac = desktop || !isPaired()
  const templates = useQuery({ queryKey: ["template-catalog"], queryFn: () => gyoza.templates(), enabled: open && mac, staleTime: 30_000 })
  const plans = usePlans(open)
  const learning = useLearningToggle(open && mac)
  const [handoffTo, setHandoffTo] = useState<Tool | undefined>()

  const threadId = currentThreadId(pathname)
  const threadState = useThreadState(threadKey(threadId))
  const chat = recent(projects.data).find((c) => c.id === threadId)
  const folder = threadState.folder || chat?.cwd || ""
  const tool: Tool | undefined = threadState.tool ?? chat?.tool
  const saved = !!threadId && !threadId.startsWith("new:")
  const pull = usePullStatus(folder, "", open && !!folder && !!threadId)
  const pr = pull.data?.number ? { number: pull.data.number, title: pull.data.title, url: pull.data.url } : undefined
  const watch = usePrWatch(threadId, open && saved && !!pr)
  const handoff = saved
    ? (plans.data ?? []).filter((p) => (p.signed_in || p.models.some((m) => m.id.includes("/"))) && p.tool !== tool)
      .map((p) => ({ tool: p.tool, name: p.name }))
    : []
  const access = accessFor(tool ?? "claude", threadState.settings.access)

  const commands = paletteCommands({
    mac,
    desktop,
    hasPulls: (PAGE_PATHS as readonly string[]).includes("/pulls"),
    templates: templates.data?.templates.map((t) => ({ id: t.id, name: t.name, about: t.about, path: t.id })),
    learning: learning.state.data ? learning.on : undefined,
    thread: threadId ? { id: threadId, saved, folder, handoff, pr, watching: !!watch.data?.on } : undefined,
  })
  const shown = filterPalette(commands, query)
  const inGroup = (group: PaletteCommand["group"]) => shown.filter((c) => c.group === group)
  const actions = inGroup("Actions")
  const pages = inGroup("Pages")
  const tabs = inGroup("Settings")

  const has = (s: string) => s.toLowerCase().includes(query)
  const names = new Map((projects.data ?? []).flatMap((p) => p.chats.map((c) => [c.id, p.name] as const)))
  const folders = (projects.data ?? []).filter((p) => has(p.name)).slice(0, 6)
  const threads = recent(projects.data)
    .filter((c) => !c.archived && (has(chatTitle(c.title)) || has(names.get(c.id) ?? "")))
    .slice(0, query ? 12 : 6)
  const said = (query === asked && asked.length >= 3 ? inside.data ?? [] : []).filter((f) => !threads.some((t) => t.id === f.id))
  const searching = query.length >= 3 && (query !== asked || inside.isFetching)

  const close = () => {
    onOpenChange(false)
    setText("")
    setProblem("")
    setBusy(false)
  }
  const changeOpen = (next: boolean) => {
    if (!next) {
      setText("")
      setProblem("")
      setBusy(false)
    }
    onOpenChange(next)
  }
  const go = (to: string) => {
    close()
    navigate(to)
  }
  const fail = (x: unknown) => {
    setBusy(false)
    setProblem(String(x).replace(/^Error: /, ""))
  }
  const run = async (c: PaletteCommand) => {
    setProblem("")
    if (c.to) return go(c.to)
    if (c.id === "newChat") return go("/")
    if (c.id === "newAgent") {
      close()
      setAgent(true)
      return
    }
    if (c.id.startsWith("newAgent:")) {
      return go(`/templates?${new URLSearchParams({ template: c.template ?? "" })}`)
    }
    if (c.id === "addProject") {
      close()
      setAdding(true)
      return
    }
    if (c.id === "showCode") {
      close()
      setPairing(true)
      return
    }
    if (c.id === "toggleTheme") {
      close()
      toggleTheme()
      return
    }
    if (c.id === "startLearning" || c.id === "stopLearning") {
      setBusy(true)
      try {
        await learning.turn.mutateAsync(c.id === "startLearning")
        close()
      } catch (e) { fail(e) }
      return
    }
    if (c.id === "openPr") {
      if (!pr) return
      setBusy(true)
      try {
        await openLink(pr.url)
        close()
      } catch { fail("Could not open the pull request.") }
      return
    }
    if (c.id === "watchPr") {
      setBusy(true)
      try {
        await watch.turn(!watch.data?.on)
        close()
      } catch (e) { fail(e) }
      return
    }
    if (c.id === "openEditor") {
      if (!folder) return
      setBusy(true)
      try {
        await gyoza.openFolder(folder)
        close()
      } catch (e) { fail(e) }
      return
    }
    if (c.id.startsWith("handoff:")) {
      if (!saved || !threadId || !folder) return
      setHandoffTo(c.tool as Tool)
      close()
    }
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
  const command = (c: PaletteCommand) => (
    <CommandItem key={c.id} value={c.id} disabled={busy} onSelect={() => void run(c)}>
      <Icon id={c.id} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{c.title}</span>
        {c.about && <span className="truncate text-xs text-muted-foreground">{c.about}</span>}
      </span>
      {c.shortcut && <CommandShortcut>{format(keys[c.shortcut])}</CommandShortcut>}
    </CommandItem>
  )

  return (
    <>
      <CommandDialog open={open} onOpenChange={changeOpen} title="Search" description="Find a page, project, thread or action" className="sm:max-w-xl">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search actions, pages, projects and threads" value={text} onValueChange={setText} />
          <CommandList className="max-h-96">
            {!!actions.length && <CommandGroup heading="Actions">{actions.map(command)}</CommandGroup>}
            {!!pages.length && <CommandGroup heading="Pages">{pages.map(command)}</CommandGroup>}
            {!!tabs.length && <CommandGroup heading="Settings">{tabs.map(command)}</CommandGroup>}
            {!!folders.length && (
              <CommandGroup heading="Projects">
                {folders.map((p) => <CommandItem key={p.path} value={p.path} onSelect={() => go(projectPath(p.path))}><FolderIcon /> {p.name}</CommandItem>)}
              </CommandGroup>
            )}
            {!!threads.length && <CommandGroup heading="Threads">{threads.map((c) => thread(c))}</CommandGroup>}
            {!!said.length && <CommandGroup heading="Said in a thread">{said.map((c) => thread(c, c.snippet))}</CommandGroup>}
            {busy ? <p className="p-3 text-sm text-muted-foreground">Working…</p>
              : problem ? <p className="p-3 text-sm text-destructive">{problem}</p>
                : searching ? <p className="p-3 text-sm text-muted-foreground">Searching inside threads…</p>
                  : inside.isError && query === asked ? <p className="p-3 text-sm text-destructive">Gyoza could not search inside threads.</p>
                    : !shown.length && !folders.length && !threads.length && !said.length && <p className="p-3 text-sm text-muted-foreground">Nothing found.</p>}
          </CommandList>
        </Command>
      </CommandDialog>
      <AddProject open={adding} onOpenChange={setAdding} />
      <NewAgentDialog open={agent} onOpenChange={setAgent} />
      <PairDialog open={pairing} onOpenChange={setPairing} />
      {handoffTo && saved && threadId && tool && (
        <HandoffDialog open onOpenChange={(next) => { if (!next) setHandoffTo(undefined) }} chat={threadId} folder={folder} tool={tool} access={access} initialTool={handoffTo} />
      )}
    </>
  )
}
