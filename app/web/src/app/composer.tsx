import { usePaneFocus } from "@/app/pane-focus"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon, ChevronDownIcon, GlobeIcon, ListChecksIcon, PaperclipIcon, PencilIcon, PlugIcon, ShieldIcon, ShieldQuestionIcon, SlidersHorizontalIcon, SquareIcon, UnlockIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router"

import { Attachments } from "@/app/attachments"
import { useAccountAccess } from "@/app/account-access"
import { CheckpointBar } from "@/app/checkpoint"
import { useAttach } from "@/app/attachments-hook"
import { Autocomplete } from "@/app/autocomplete"
import { rankItems, triggerAt, type PickItem } from "@/app/autocomplete-logic"
import { useLimits, usePlans } from "@/app/data"
import { useConnectors } from "@/app/knowledge/data"
import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { binding, format, matches, useChord, useEscape, useShortcut } from "@/app/shortcuts"
import { TOOLS } from "@/app/settings/tools"
import { SlashList } from "@/app/slash"
import { useSlash, type Slash } from "@/app/slash-store"
import { ticketModel } from "@/app/tickets/ticket"
import { VoiceButton } from "@/app/voice"
import { accessFor, addFiles, drain, readBrowser, stop, ticketIn, update, useThreadState, type Access, type Message, type Settings } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item"
import { gyoza, isCopy, type Browser, type Plan, type PlanModel, type Tool } from "@/lib/gyoza"
import { contextFull, contextPercent, contextWarning, contextWords } from "@/lib/tokens"
import { cn } from "@/lib/utils"

export type { Message }

const ACCESS = {
  inherit: ["As in Claude Code", "Uses Claude Code’s own permission setting", ShieldIcon],
  plan: ["Plan", "Reads and proposes a plan; changes nothing", ListChecksIcon],
  ask: ["Ask first", "Asks you before each command or file change your tool needs permission for", ShieldQuestionIcon],
  edit: ["Edit files", "Changes files without asking; your tool's own rules decide the rest", PencilIcon],
  full: ["Full access", "Runs anything without asking, inside or outside the folder", UnlockIcon],
} as const
const word = (effort: string) => (!effort ? "Default" : effort === "xhigh" ? "Extra high" : effort[0].toUpperCase() + effort.slice(1))
// The last picks, under the same names the previous screens used.
const kept = (key: string) => localStorage.getItem(key) ?? undefined
/** A plan's current models, and the ones to fold away. A plan that does not say shows its first three and any the person added. */
const isOlder = (m: PlanModel, n: number) => m.older ?? (n > 2 && !m.id.includes("/"))
const newest = (p: Plan) => p.models.filter((m, n) => !isOlder(m, n))
const older = (p: Plan) => p.models.filter(isOlder)

/** One model: a click picks it, its side menu picks how long it thinks. `effort` is set on the picked one. */
function ModelItem({ plan, model, effort, onPick }: { plan: Plan; model: PlanModel; effort?: string; onPick: (effort?: string) => void }) {
  const levels = model.efforts ?? []
  const picked = effort !== undefined
  const label = <><ToolLogo tool={plan.tool} /><span title={model.id}>{model.name}</span>{picked && effort && <span className="ml-auto text-xs text-muted-foreground">{word(effort)}</span>}</>
  if (!levels.length) return <DropdownMenuItem onClick={() => onPick()}>{label}</DropdownMenuItem>
  return (
    <DropdownMenuSub>
      {/* A tap only opens the thinking levels; a mouse can hover, so its click picks the model. */}
      <DropdownMenuSubTrigger onClick={() => { if (!matchMedia("(pointer: coarse)").matches) onPick() }}>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-44">
        <DropdownMenuRadioGroup value={picked ? effort : "none"} onValueChange={(v: string) => onPick(v)}>
          <DropdownMenuLabel className="font-normal">Thinking</DropdownMenuLabel>
          {["", ...levels].map((e) => <DropdownMenuRadioItem closeOnClick key={e} value={e}>{word(e)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

const keptPick = (tool: Tool): { model?: string; effort?: string } => JSON.parse(kept(`pick:${tool}`) ?? "{}")

export function Composer({ placeholder, thread, tool: started, folder = "", chat = "", revision, context, onSend, onReview, words, children }: {
  placeholder: string
  thread?: string // which thread this box belongs to; other pages are told apart by their address
  tool?: Tool // a thread stays with the agent it started with
  folder?: string
  chat?: string // saved chat id, for /rename
  revision?: number
  context?: { used: number; window: number } // the last turn's context size and the model's window
  onSend: (m: Message) => void
  onReview?: () => void
  words?: boolean // words and files only: no model or access to pick
  children?: React.ReactNode
}) {
  const active = usePaneFocus()
  const account = useAccountAccess()
  const navigate = useNavigate()
  const address = useLocation().pathname
  const key = thread ?? address
  const state = useThreadState(key)
  const queries = useQueryClient()
  const plans = usePlans()
  const limits = useLimits()
  const loads = useQuery({ queryKey: ["loads"], queryFn: gyoza.loads, staleTime: Infinity, enabled: !started })
  const connectors = useConnectors()
  // In a ticket's copy the model comes from the ticket, and a pick is saved on it.
  const ticket = useQuery({ queryKey: ["tickets", "in", folder], queryFn: async () => (await ticketIn(folder)) ?? null, enabled: isCopy(folder) }).data
  const attach = useAttach((paths) => addFiles(key, paths))
  const [modelOpen, setModelOpen] = useState(false)
  const [accessOpen, setAccessOpen] = useState(false)
  const [connOpen, setConnOpen] = useState(false)
  useShortcut("modelMenu", () => active && setModelOpen(true))
  useShortcut("accessMenu", () => active && setAccessOpen(true))
  const box = useRef<HTMLTextAreaElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [caret, setCaret] = useState(0)
  const [index, setIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [above, setAbove] = useState(false)
  const [room, setRoom] = useState(288)
  const mention = triggerAt(state.draft, caret, "@")
  const listing = useQuery({
    queryKey: ["files", folder],
    queryFn: () => gyoza.files(folder),
    enabled: !!folder && !!mention,
    staleTime: 5000,
  })
  const hits = mention && listing.data ? rankItems(listing.data.items, mention.query) : []
  const open = !!mention && !dismissed
  const pickAt = Math.min(index, Math.max(0, hits.length - 1))
  useEffect(() => {
    if (!open || !wrap.current) return
    const fit = () => {
      const r = wrap.current!.getBoundingClientRect()
      const up = r.top > 280 && window.innerHeight - r.bottom < 280
      setAbove(up)
      setRoom(Math.max(96, Math.min(288, (up ? r.top : window.innerHeight - r.bottom) - 16)))
    }
    fit()
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
  }, [open, state.draft])

  const place = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? el.value.length)
  const insert = (item: PickItem) => {
    if (!mention) return
    const token = `@${item.path}${item.dir ? "/" : ""}`
    const next = `${state.draft.slice(0, mention.start)}${token}${item.dir ? "" : " "}${state.draft.slice(caret)}`
    const at = mention.start + token.length + (item.dir ? 0 : 1)
    update(key, { draft: next })
    if (!item.dir) addFiles(key, [`${folder.replace(/\/$/, "")}/${item.path}`])
    setDismissed(false)
    setIndex(0)
    requestAnimationFrame(() => {
      const el = box.current
      if (!el) return
      el.focus()
      el.setSelectionRange(at, at)
      setCaret(at)
    })
  }

  const sections = plans.data?.filter((p) => !started || p.tool === started).map((p) =>
    p.signed_in ? p : { ...p, models: p.models.filter((m) => m.id.includes("/")) }) ?? []
  const offered = sections.filter((p) => p.signed_in || p.models.length)
  const last = kept("pick:last") as Tool | undefined
  const tool: Tool = started ?? state.settings.tool ?? offered.find((p) => p.tool === last)?.tool ?? offered[0]?.tool ?? "claude"
  const plan = offered.find((p) => p.tool === tool)
  const picked = !state.settings.tool || state.settings.tool === tool ? state.settings : {}
  const wanted = picked.model || (ticket ? ticketModel(ticket, tool) : keptPick(tool).model)
  const chosen = plan?.models.find((m) => m.id === wanted || (wanted && m.aliases?.includes(wanted)))
    ?? (ticket && wanted ? undefined : plan?.models[0])
  const model = chosen?.id ?? (ticket ? wanted ?? "" : "")
  const effortWanted = picked.effort ?? keptPick(tool).effort ?? ""
  const effort = chosen?.efforts?.includes(effortWanted) ? effortWanted : ""
  const browser: Browser = tool === "claude" ? (state.settings.browser ?? readBrowser(state.session || key)) : ""
  const own = !started && (state.settings.own ?? kept("ownCopy") === "1")
  const branches = useQuery({ queryKey: ["branches", folder], queryFn: () => gyoza.branches(folder), enabled: !!folder && own && !started })
  const from = (state.settings.fromFolder === folder && state.settings.from) || branches.data?.current || "" // a pick belongs to its project
  const without = state.settings.without ?? kept("pick:without")?.split(",").filter(Boolean) ?? []
  const keep = state.session || key
  const off = state.settings.off ?? (kept(`off:${keep}`) ?? kept(`off:${key}`))?.split(",").filter(Boolean) ?? []
  const listed = (connectors.data ?? []).filter((c) => (tool === "codex" ? c.codex : tool === "claude" ? c.claude : false))
  const access = accessFor(tool, state.settings.access)
  const [accessName, , AccessIcon] = ACCESS[access]
  const modelKeys = format(useChord("modelMenu"))
  const accessKeys = format(useChord("accessMenu"))
  const modelName = chosen?.name ?? TOOLS[tool]

  const choose = (patch: Partial<Settings>) => update(key, { settings: { ...state.settings, ...patch } })
  const [pickProblem, setPickProblem] = useState("")
  const pickModel = (to: Tool, id: string, level?: string) => {
    const next = offered.find((p) => p.tool === to)
    const chosenModel = next?.models.find((m) => m.id === id)
    const allowed = chosenModel?.efforts ?? []
    const wanted = level ?? keptPick(to).effort ?? ""
    const nextEffort = allowed.includes(wanted) ? wanted : ""
    // On a ticket, changing only the thinking level is not a pick of the model.
    const picks = !ticket || level === undefined || to !== tool || id !== model
    choose({ tool: to, model: picks ? id : (picked.model ?? ""), effort: nextEffort })
    if (!started) localStorage.setItem("pick:last", to)
    localStorage.setItem(`pick:${to}`, JSON.stringify({ ...keptPick(to), ...(ticket ? {} : { model: id }), effort: nextEffort }))
    if (ticket && picks) {
      setPickProblem("")
      void gyoza.setTicket(ticket.id, { model: id }).then(() => queries.invalidateQueries({ queryKey: ["tickets"] })).catch((err: unknown) => {
        setPickProblem(`The ticket was not updated: ${err instanceof Error ? err.message : String(err)}`)
      })
    }
  }
  const toggleLoad = (name: string, on: boolean) => {
    const next = on ? without.filter((w) => w !== name) : [...without, name]
    localStorage.setItem("pick:without", next.join(","))
    choose({ without: next })
  }
  const toggleOff = (name: string, on: boolean) => {
    const next = on ? off.filter((x) => x !== name) : [...off.filter((x) => x !== name), name]
    localStorage.setItem(`off:${key}`, next.join(","))
    if (state.session) localStorage.setItem(`off:${state.session}`, next.join(","))
    choose({ off: next })
  }

  const slash = useSlash(folder, tool, state.draft)
  useEscape(active && open, () => setDismissed(true))
  useEscape(active && slash.open, slash.close)
  const [note, setNote] = useState("")
  const percent = context ? contextPercent(context.used, context.window) : 0
  const warning = context ? contextWarning(percent) : ""
  const fail = (text: string) => { slash.setError(""); setNote(text) }

  const takeSlash = async (text: string) => {
    const m = text.match(/^\/(model|access|compact|rename)(?:\s+([\s\S]+))?$|^\/(review|fork)$/i)
    if (!m) return false
    const name = (m[1] ?? m[3]).toLowerCase(), arg = (m[2] || "").trim()
    setNote("")
    if (name === "compact") {
      if (tool !== "claude") { fail("Compact works with Claude."); return "fail" as const }
      return false
    }
    if (name === "model") {
      if (!arg) { fail("Name a model, e.g. /model sonnet"); return "fail" as const }
      const hit = plan?.models.find((x) => x.id === arg || x.aliases?.includes(arg) || x.name.toLowerCase() === arg.toLowerCase())
      if (!hit) { fail(`No model named ${arg}`); return "fail" as const }
      pickModel(tool, hit.id)
      return true
    }
    if (name === "access") {
      const level = ({ inherit: "inherit", ask: "ask", "ask first": "ask", plan: "plan", edit: "edit", "edit files": "edit", full: "full", "full access": "full" } as const)[arg.toLowerCase()]
      if (level === "inherit" && tool !== "claude") { fail("The inherited permission level needs Claude Code."); return "fail" as const }
      if (level === "ask" && tool === "grok") { fail("Ask first needs Claude Code or Codex."); return "fail" as const }
      if (!level) { fail("Access is plan, ask, edit, full, or inherit for Claude Code."); return "fail" as const }
      localStorage.setItem("pick:access", level)
      choose({ access: level })
      return true
    }
    if (name === "review") {
      if (!onReview) { fail("Review works in a thread."); return "fail" as const }
      onReview()
      return true
    }
    if (name === "fork") {
      if (started) { fail("This thread has already started."); return "fail" as const }
      localStorage.setItem("ownCopy", "1")
      choose({ own: true })
      return true
    }
    if (!chat) { fail("Rename works in a thread."); return "fail" as const }
    if (!arg) { fail("Give the thread a name."); return "fail" as const }
    try {
      await gyoza.markThread(chat, { title: arg })
      await queries.invalidateQueries({ queryKey: ["projects"] })
    } catch (e) { fail(String(e).replace(/^Error: /, "")); return "fail" as const }
    return true
  }

  const pickSlash = (row: Slash) => {
    slash.setPick(0)
    if (row.kind === "gyoza" && (row.name === "review" || row.name === "fork")) {
      update(key, { draft: "" })
      void takeSlash(`/${row.name}`)
      return
    }
    update(key, { draft: `${row.insert} ` })
  }

  const uncertain = !!account && !state.run && !!localStorage.getItem(`account-send:${key}`)
  const draftBase = account && Number(localStorage.getItem(`draft-base:${key}`))
  const changed = !!draftBase && !!revision && revision > draftBase
  const canSend = !account || (!account.lost && account.status.state === "ok" && account.status.grant === "control" && !state.run && !uncertain && !changed)
  const ready = canSend && !!state.draft.trim() && !attach.saving
  const send = () => {
    if (!ready) return
    const text = state.draft.trim()
    void takeSlash(text).then((taken) => {
      if (taken === "fail") return
      if (taken) { update(key, { draft: "" }); return }
      const files = state.files
      if (!account || !chat) update(key, { draft: "", files: [], lastSent: text })
      onSend({ text, files, tool, model, effort, access, browser, own, from: own ? from : "", without: started || tool !== "claude" ? [] : without, off: tool === "grok" ? [] : off })
    })
  }

  return (
    <div className="flex flex-col gap-2">
      {account && state.draft && !state.run && !canSend && (
        <p className="flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground" role="status">
          {uncertain ? "Gyoza could not confirm the last send. Check the latest messages on the computer before sending again."
            : account.lost || account.status.state !== "ok" ? "Draft saved in this browser. Not sent."
            : account.status.grant !== "control" ? "Draft saved in this browser. Ask for control to send."
            : "The thread changed since this draft was saved. Review the latest messages before sending."}
          {uncertain && !account.lost && account.status.state === "ok" && <Button size="xs" variant="ghost" onClick={() => { localStorage.removeItem(`account-send:${key}`); update(key, { error: "" }) }}>I checked</Button>}
          {changed && !uncertain && !account.lost && account.status.state === "ok" && account.status.grant === "control" && <Button size="xs" variant="ghost" onClick={() => {
            localStorage.setItem(`draft-base:${key}`, String(revision))
            update(key, { error: "" })
          }}>Use this draft</Button>}
        </p>
      )}
      {!!state.queue.length && (
        <Rows aria-label="Waiting to be sent">
          {state.queue.map((q, n) => (
            <Item key={n} size="xs" className="rounded-none">
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-1 font-normal"><span className="mr-2 text-muted-foreground">{n ? "Then" : "Next"}</span>{q.text}</ItemTitle>
              </ItemContent>
              <ItemActions>
                {n === 0 && !state.run && <Button variant="ghost" size="xs" onClick={() => void drain(key)}>Send now</Button>}
                <Button variant="ghost" size="icon-xs" aria-label="Remove" onClick={() => update(key, { queue: state.queue.filter((_, i) => i !== n) })}><XIcon /></Button>
              </ItemActions>
            </Item>
          ))}
        </Rows>
      )}
      {context && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-xs text-muted-foreground" data-context-meter="">
          <span aria-hidden className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-muted">
            <span className={cn("block h-full rounded-full", contextFull(percent) ? "bg-wait" : "bg-foreground/45")} style={{ width: `${percent}%` }} />
          </span>
          <span className="tabular-nums">{contextWords(context.used, context.window)}</span>
          {warning && <span className="text-wait">{warning}</span>}
        </div>
      )}
      {context && chat && contextFull(percent) && <CheckpointBar chat={chat} folder={folder} tool={tool} access={access} used={context.used} />}
      <div className="relative" ref={wrap}>
      {open && (
          <Autocomplete className={above ? "bottom-full mb-1" : "top-full mt-1"} maxHeight={room}
            items={hits} index={pickAt} empty="No files match."
            loading={!!folder && listing.isPending}
            problem={!folder ? "Pick a project to point at a file." : listing.isError ? "Could not list files in this folder." : ""}
            onIndex={setIndex} onPick={insert} />
      )}
      {slash.open && <SlashList rows={slash.rows} pick={slash.pick} up={!!thread} onPick={pickSlash} />}
      <InputGroup className="glass-thick rounded-3xl has-[[data-slot=input-group-control]:focus-visible]:ring-0!">
        {!!state.files.length && (
          <InputGroupAddon align="block-start" className="px-4 pt-3.5">
            <Attachments files={state.files} onRemove={(path) => update(key, { files: state.files.filter((f) => f !== path) })} />
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={box}
          autoFocus={active}
          className="max-h-56 min-h-12 px-4 pt-3.5 text-[0.9375rem]"
          placeholder={placeholder}
          value={state.draft}
          onChange={(e) => {
            if (account && revision && !state.draft) localStorage.setItem(`draft-base:${key}`, String(revision))
            update(key, { draft: e.target.value }); place(e.target); setIndex(0); setDismissed(false)
          }}
          onClick={(e) => place(e.currentTarget)}
          onKeyUp={(e) => place(e.currentTarget)}
          onPaste={attach.paste}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (slash.open) {
              if (e.key === "Escape") { e.preventDefault(); slash.close(); return }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                const n = slash.rows.length
                slash.setPick((slash.pick + (e.key === "ArrowDown" ? 1 : n - 1)) % n)
                return
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
                e.preventDefault()
                pickSlash(slash.rows[slash.pick])
                return
              }
            }
            if (open && hits.length) {
              if (e.key === "Escape") { e.preventDefault(); setDismissed(true); return }
              if (e.key === "ArrowDown") { e.preventDefault(); setIndex((n) => (n + 1) % hits.length); return }
              if (e.key === "ArrowUp") { e.preventDefault(); setIndex((n) => (n - 1 + hits.length) % hits.length); return }
              if ((e.key === "Enter" || e.key === "Tab") && hits[pickAt]) { e.preventDefault(); insert(hits[pickAt]); return }
            }
            if (matches(e.nativeEvent, binding("recall")) && !state.draft && (state.lastSent || state.turns.at(-1)?.request)) {
              e.preventDefault()
              update(key, { draft: state.lastSent || state.turns.at(-1)!.request })
              return
            }
            if (e.key !== "Enter" || e.shiftKey) return
            e.preventDefault()
            send()
          }}
        />
        <InputGroupAddon align="block-end" className="flex-wrap gap-1 px-2.5 pb-2.5">
          {children}
          {attach.input}
          <InputGroupButton size="icon-sm" variant="ghost" onClick={attach.pick} aria-label="Attach files" title="Attach files, or drop or paste them">
            <PaperclipIcon />
          </InputGroupButton>
          {!words && <>
          <DropdownMenu open={modelOpen} onOpenChange={setModelOpen}>
            <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" aria-label={`Model: ${modelName}`} title={`${model || "Model"} (${modelKeys})`} />}>
              <ToolLogo tool={tool} /> {modelName}{effort ? ` · ${word(effort)}` : ""} <ChevronDownIcon className="opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-80">
              {!sections.length && (
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="font-normal">
                    {plans.isPending ? "Looking for your plans…" : plans.isError ? "Could not load plans." : "No models available for this chat."}
                  </DropdownMenuLabel>
                  {!plans.isPending && <DropdownMenuItem onClick={() => navigate("/settings/connections")}>
                    <PlugIcon /> Connect a plan
                  </DropdownMenuItem>}
                </DropdownMenuGroup>
              )}
              {sections.map((p, n) => (
                <DropdownMenuGroup key={p.tool}>
                  {n > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="flex justify-between gap-4 font-normal">
                    {p.name}
                    {limits.data?.[p.tool] && <span className="text-wait">{limits.data[p.tool]!.text.replace(/^.*reached, /, "")}</span>}
                  </DropdownMenuLabel>
                  {!p.installed ? <DropdownMenuItem disabled>Not installed</DropdownMenuItem>
                    : !p.signed_in ? <DropdownMenuItem onClick={() => navigate("/settings/connections")}>
                      <PlugIcon /> Sign in to {p.name}
                    </DropdownMenuItem>
                    : !p.models.length && <DropdownMenuItem disabled>No models available</DropdownMenuItem>}
                  {newest(p).map((m) => <ModelItem key={m.id} plan={p} model={m} effort={p.tool === tool && m.id === model ? effort : undefined} onPick={(level) => { pickModel(p.tool, m.id, level); setModelOpen(false) }} />)}
                  {older(p).length > 0 && (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger className="text-muted-foreground">More {p.name} models</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="max-h-80 w-60">
                        {older(p).map((m) => <ModelItem key={m.id} plan={p} model={m} effort={p.tool === tool && m.id === model ? effort : undefined} onPick={(level) => { pickModel(p.tool, m.id, level); setModelOpen(false) }} />)}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  )}
                </DropdownMenuGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu open={accessOpen} onOpenChange={setAccessOpen}>
            <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" aria-label={`Access: ${accessName}`} title={`What it may do without asking (${accessKeys})`} />}>
              <AccessIcon /> {accessName}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuGroup>
                {Object.entries(ACCESS).filter(([k]) => (tool === "claude" || k !== "inherit") && (tool !== "grok" || k !== "ask")).map(([value, [name, about, Icon]]) => (
                  <DropdownMenuItem key={value} onClick={() => {
                    localStorage.setItem("pick:access", value)
                    choose({ access: value as Access })
                  }}>
                    <Icon /> <span className="flex flex-col">{name}<span className="text-xs text-muted-foreground">{about}</span></span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {tool !== "grok" && (
            <DropdownMenu open={connOpen} onOpenChange={setConnOpen}>
              <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" aria-label="Connectors" title="Connectors for this thread" />}>
                <PlugIcon /> {off.length ? `${off.length} off` : "Connectors"}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-72">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="font-normal">Connectors for this thread</DropdownMenuLabel>
                  {connectors.isPending && <p className="px-1.5 py-1 text-xs text-muted-foreground">Asking Claude Code and Codex.</p>}
                  {connectors.isError && <p className="px-1.5 py-1 text-xs text-destructive">Could not list your connectors.</p>}
                  {!connectors.isPending && !connectors.isError && listed.length === 0 && (
                    <p className="px-1.5 py-1 text-xs text-muted-foreground">No connectors for this agent yet.</p>
                  )}
                  {listed.map((c) => (
                    <DropdownMenuCheckboxItem key={c.name} checked={!off.includes(c.name)} onCheckedChange={(on) => toggleOff(c.name, on)}>
                      <span className="flex flex-col">{c.name}<span className="text-xs text-muted-foreground">{c[tool === "codex" ? "codex" : "claude"] === "sign-in" ? "Needs sign-in" : c[tool === "codex" ? "codex" : "claude"] === "off" ? "Turned off in settings" : c[tool === "codex" ? "codex" : "claude"] === "failed" ? "Not connecting" : "On by default"}</span></span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {(tool === "claude" || !started) && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<InputGroupButton size="icon-sm" variant="ghost" aria-label="More options" title="More options" />}>
                <SlidersHorizontalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-72">
                {tool === "claude" && (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="font-normal">Browser</DropdownMenuLabel>
                    <DropdownMenuRadioGroup value={browser} onValueChange={(v: string) => choose({ browser: v as Browser })}>
                      <DropdownMenuRadioItem closeOnClick value="">
                        <span className="flex flex-col">As in Claude<span className="text-xs text-muted-foreground">Follow your Claude setting</span></span>
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem closeOnClick value="on">
                        <span className="flex flex-col">On<span className="text-xs text-muted-foreground">Sees and controls Chrome, with your sign-ins</span></span>
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem closeOnClick value="off">
                        <span className="flex flex-col">Off<span className="text-xs text-muted-foreground">No Chrome for this thread</span></span>
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                )}
                <DropdownMenuGroup>
                  {!started && (
                    <DropdownMenuCheckboxItem checked={own} onCheckedChange={(on) => {
                      localStorage.setItem("ownCopy", on ? "1" : "0")
                      choose({ own: on })
                    }}>
                      <span className="flex flex-col">Work in its own copy<span className="text-xs text-muted-foreground">A separate branch, so threads do not clash</span></span>
                    </DropdownMenuCheckboxItem>
                  )}
                  {!started && own && !!branches.data?.branches.length && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>Start the copy from</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={from} onValueChange={(branch) => choose({ from: branch, fromFolder: folder })}>
                        {branches.data.branches.map((branch) => (
                          <DropdownMenuRadioItem key={branch} value={branch}>{branch}</DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  )}
                  {!started && tool === "claude" && (
                    <>
                      <DropdownMenuCheckboxItem checked={!without.includes("rules")} onCheckedChange={(on) => toggleLoad("rules", on)}>
                        <span className="flex flex-col">Load my rules
                          {loads.data && <span className="text-xs text-muted-foreground">{loads.data.rules.files} files, {loads.data.rules.kb} KB</span>}
                        </span>
                      </DropdownMenuCheckboxItem>
                      <DropdownMenuCheckboxItem checked={!without.includes("connectors")} onCheckedChange={(on) => toggleLoad("connectors", on)}>
                        <span className="flex flex-col">Load all connectors<span className="text-xs text-muted-foreground">Off keeps only Gyoza's own</span></span>
                      </DropdownMenuCheckboxItem>
                    </>
                  )}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {tool === "claude" && browser && (
            <InputGroupButton size="sm" variant="secondary" onClick={() => choose({ browser: "" })} title="Follow Claude's own browser setting">
              <GlobeIcon /> Browser {browser} <XIcon className="opacity-50" />
            </InputGroupButton>
          )}
          </>}
          <span className="ml-auto flex gap-1">
            {state.run && state.tool !== "grok" && ready && !state.files.length && (
              <InputGroupButton size="sm" disabled={state.stopping} onClick={async () => {
                const steer = state.draft.trim()
                update(key, { draft: "", lastSent: steer })
                try { await gyoza.reply(state.run, { steer }) }
                catch (e) { update(key, { draft: steer, error: String(e) }) }
              }}>Steer now</InputGroupButton>
            )}
            <VoiceButton box={key} folder={folder} active={active} />
            {state.run && (
              <InputGroupButton size="icon-sm" variant={ready ? "ghost" : "default"} className="rounded-full" disabled={state.stopping} onClick={() => stop(key)} aria-label="Stop">
                <SquareIcon className="size-3 fill-current" />
              </InputGroupButton>
            )}
            {(!state.run || ready) && (
              <InputGroupButton size="icon-sm" variant="default" className="rounded-full bg-yuzu text-black hover:bg-yuzu/85 transition-opacity aria-disabled:opacity-30" aria-disabled={!ready} onClick={send}
                title={state.run ? "Send when it finishes" : "Send"} aria-label={state.run ? "Send when it finishes" : "Send"}>
                <ArrowUpIcon />
              </InputGroupButton>
            )}
          </span>
        </InputGroupAddon>
      </InputGroup>
      </div>
      {(note || (state.draft.startsWith("/") && slash.error) || attach.problem || pickProblem) && <p className="px-2 text-xs text-destructive">{note || (state.draft.startsWith("/") && slash.error) || attach.problem || pickProblem}</p>}
    </div>
  )
}
