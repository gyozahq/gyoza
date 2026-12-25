import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ArrowUpIcon, BrainIcon, ChevronDownIcon, EyeIcon, GlobeIcon, PaperclipIcon, PencilIcon, SlidersHorizontalIcon, SquareIcon, UnlockIcon, XIcon } from "lucide-react"
import { useLocation } from "react-router"

import { Attachments, useAttach } from "@/app/attachments"
import { useLimits, usePlans } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { SlashList, useSlash, type Slash } from "@/app/slash"
import { addFiles, drain, stop, ticketIn, ticketModel, update, useThreadState, type Access, type Message, type Settings } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item"
import { gyoza, isCopy, type Tool } from "@/lib/gyoza"

export type { Message }

const ACCESS = {
  plan: ["Read only", "Reads and proposes; changes nothing", EyeIcon],
  edit: ["Can edit files", "Changes files in this folder", PencilIcon],
  full: ["Full access", "Can run anything, inside or outside the folder", UnlockIcon],
} as const
const word = (effort: string) => (!effort ? "Default" : effort === "xhigh" ? "Extra high" : effort[0].toUpperCase() + effort.slice(1))
// The last picks, under the same names the previous screens used.
const kept = (key: string) => localStorage.getItem(key) ?? undefined
const keptPick = (tool: Tool): { model?: string; effort?: string } => JSON.parse(kept(`pick:${tool}`) ?? "{}")

export function Composer({ placeholder, thread, tool: started, folder = "", chat = "", onSend, onReview, children }: {
  placeholder: string
  thread?: string // which thread this box belongs to; other pages are told apart by their address
  tool?: Tool // a thread stays with the agent it started with
  folder?: string
  chat?: string // saved chat id, for /rename
  onSend: (m: Message) => void
  onReview?: () => void
  children?: React.ReactNode
}) {
  const address = useLocation().pathname
  const key = thread ?? address
  const state = useThreadState(key)
  const queries = useQueryClient()
  const plans = usePlans()
  const limits = useLimits()
  const loads = useQuery({ queryKey: ["loads"], queryFn: gyoza.loads, staleTime: Infinity, enabled: !started })
  // In a ticket's copy the model comes from the ticket, and a pick is saved on it.
  const ticket = useQuery({ queryKey: ["tickets", "in", folder], queryFn: async () => (await ticketIn(folder)) ?? null, enabled: isCopy(folder) }).data
  const attach = useAttach((paths) => addFiles(key, paths))

  const offered = plans.data?.filter((p) => p.signed_in && (!started || p.tool === started)) ?? []
  const last = kept("pick:last") as Tool | undefined
  const tool: Tool = started ?? state.settings.tool ?? offered.find((p) => p.tool === last)?.tool ?? offered[0]?.tool ?? "claude"
  const plan = offered.find((p) => p.tool === tool)
  const picked = !state.settings.tool || state.settings.tool === tool ? state.settings : {}
  const wanted = picked.model || (ticket ? ticketModel(ticket, tool) : keptPick(tool).model)
  const model = ticket ? (wanted ?? "") : (plan?.models.find((m) => m.id === wanted)?.id ?? plan?.models[0]?.id ?? "")
  const effortWanted = picked.effort ?? keptPick(tool).effort ?? ""
  const effort = plan?.efforts.includes(effortWanted) ? effortWanted : ""
  const access: Access = state.settings.access ?? (kept("pick:access") as Access | undefined) ?? "edit"
  const browser = tool === "claude" && (state.settings.browser ?? !!kept(`browser:${state.session || key}`))
  const own = !started && (state.settings.own ?? kept("ownCopy") === "1")
  const without = state.settings.without ?? kept("pick:without")?.split(",").filter(Boolean) ?? []
  const [accessName, , AccessIcon] = ACCESS[access]

  const choose = (patch: Partial<Settings>) => update(key, { settings: { ...state.settings, ...patch } })
  const pickModel = (to: Tool, id: string) => {
    choose({ tool: to, model: id, effort: keptPick(to).effort ?? "" })
    if (!started) localStorage.setItem("pick:last", to)
    if (ticket) void gyoza.setTicket(ticket.id, { model: id }).then(() => queries.invalidateQueries({ queryKey: ["tickets"] }))
    else localStorage.setItem(`pick:${to}`, JSON.stringify({ ...keptPick(to), model: id }))
  }
  const toggleLoad = (name: string, on: boolean) => {
    const next = on ? without.filter((w) => w !== name) : [...without, name]
    localStorage.setItem("pick:without", next.join(","))
    choose({ without: next })
  }

  const slash = useSlash(folder, tool, state.draft)
  const [note, setNote] = useState("")
  const fail = (text: string) => { slash.setError(""); setNote(text) }

  const takeSlash = async (text: string) => {
    const m = text.match(/^\/(model|access|review|compact|fork|rename)(?:\s+([\s\S]+))?$/i)
    if (!m) return false
    const name = m[1].toLowerCase(), arg = (m[2] || "").trim()
    setNote("")
    if (name === "compact") {
      if (tool !== "claude") { fail("Compact works with Claude."); return "fail" as const }
      return false
    }
    if (name === "model") {
      if (!arg) { fail("Name a model, e.g. /model sonnet"); return "fail" as const }
      const hit = plan?.models.find((x) => x.id === arg || x.name.toLowerCase() === arg.toLowerCase())
      if (!hit) { fail(`No model named ${arg}`); return "fail" as const }
      pickModel(tool, hit.id)
      return true
    }
    if (name === "access") {
      const level = ({ plan: "plan", edit: "edit", "edit files": "edit", full: "full", "full access": "full" } as const)[arg.toLowerCase()]
      if (!level) { fail("Access is plan, edit, or full."); return "fail" as const }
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

  const ready = !!state.draft.trim() && !attach.saving
  const send = () => {
    if (!ready) return
    const text = state.draft.trim()
    void takeSlash(text).then((taken) => {
      if (taken === "fail") return
      if (taken) { update(key, { draft: "" }); return }
      const files = state.files
      update(key, { draft: "", files: [] })
      onSend({ text, files, tool, model, effort, access, browser, own, without: started || tool !== "claude" ? [] : without })
    })
  }

  return (
    <div className="flex flex-col gap-2">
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
      <div className="relative">
      {slash.open && <SlashList rows={slash.rows} pick={slash.pick} loading={slash.loading} up={!!thread} onPick={pickSlash} />}
      <InputGroup className="rounded-2xl bg-card shadow-sm has-[[data-slot=input-group-control]:focus-visible]:border-foreground/25 has-[[data-slot=input-group-control]:focus-visible]:ring-0! dark:bg-card">
        {!!state.files.length && (
          <InputGroupAddon align="block-start" className="px-4 pt-3.5">
            <Attachments files={state.files} onRemove={(path) => update(key, { files: state.files.filter((f) => f !== path) })} />
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          autoFocus
          className="max-h-56 min-h-12 px-4 pt-3.5 text-[15px]"
          placeholder={placeholder}
          value={state.draft}
          onChange={(e) => update(key, { draft: e.target.value })}
          onPaste={attach.paste}
          onKeyDown={(e) => {
            if (slash.open) {
              if (e.key === "Escape") { e.preventDefault(); slash.close(); return }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                const n = slash.rows.length
                if (n) slash.setPick((slash.pick + (e.key === "ArrowDown" ? 1 : n - 1)) % n)
                return
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                pickSlash(slash.rows[slash.pick])
                return
              }
            }
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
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
          <DropdownMenu>
            <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
              <ToolLogo tool={tool} /> {plan?.models.find((m) => m.id === model)?.name ?? (model || "Model")} <ChevronDownIcon className="opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              {offered.map((p, n) => (
                <DropdownMenuRadioGroup key={p.tool} value={`${tool}:${model}`} onValueChange={(v: string) => pickModel(p.tool, v.slice(p.tool.length + 1))}>
                  {n > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="flex justify-between gap-4 font-normal">
                    {p.name}
                    {limits.data?.[p.tool] && <span className="text-wait">{limits.data[p.tool]!.text.replace(/^.*reached, /, "")}</span>}
                  </DropdownMenuLabel>
                  {p.models.map((m) => (
                    <DropdownMenuRadioItem closeOnClick key={m.id} value={`${p.tool}:${m.id}`}>
                      <ToolLogo tool={p.tool} /> {m.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" title="How long it thinks" />}>
              <BrainIcon /> {word(effort)} <ChevronDownIcon className="opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-44">
              <DropdownMenuRadioGroup value={effort} onValueChange={(v: string) => {
                choose({ tool, model, effort: v })
                localStorage.setItem(`pick:${tool}`, JSON.stringify({ ...keptPick(tool), effort: v }))
              }}>
                <DropdownMenuLabel className="font-normal">Thinking</DropdownMenuLabel>
                {["", ...(plan?.efforts ?? [])].map((e) => <DropdownMenuRadioItem closeOnClick key={e} value={e}>{word(e)}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
              <AccessIcon /> {accessName}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuGroup>
                {Object.entries(ACCESS).map(([value, [name, about, Icon]]) => (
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
          {(tool === "claude" || !started) && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<InputGroupButton size="icon-sm" variant="ghost" aria-label="More options" title="More options" />}>
                <SlidersHorizontalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-72">
                <DropdownMenuGroup>
                  {tool === "claude" && (
                    <DropdownMenuCheckboxItem checked={browser} onCheckedChange={(on) => choose({ browser: on })}>
                      <span className="flex flex-col">Use my browser<span className="text-xs text-muted-foreground">Sees and controls Chrome, with your sign-ins</span></span>
                    </DropdownMenuCheckboxItem>
                  )}
                  {!started && (
                    <DropdownMenuCheckboxItem checked={own} onCheckedChange={(on) => {
                      localStorage.setItem("ownCopy", on ? "1" : "0")
                      choose({ own: on })
                    }}>
                      <span className="flex flex-col">Work in its own copy<span className="text-xs text-muted-foreground">A separate branch, so threads do not clash</span></span>
                    </DropdownMenuCheckboxItem>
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
          {browser && (
            <InputGroupButton size="sm" variant="secondary" onClick={() => choose({ browser: false })} title="Turn the browser off">
              <GlobeIcon /> Browser on <XIcon className="opacity-50" />
            </InputGroupButton>
          )}
          <span className="ml-auto flex gap-1">
            {state.run && (
              <InputGroupButton size="icon-sm" variant={ready ? "ghost" : "default"} className="rounded-full" disabled={state.stopping} onClick={() => stop(key)} aria-label="Stop">
                <SquareIcon className="size-3 fill-current" />
              </InputGroupButton>
            )}
            {(!state.run || ready) && (
              <InputGroupButton size="icon-sm" variant="default" className="rounded-full transition-opacity aria-disabled:opacity-30" aria-disabled={!ready} onClick={send}
                aria-label={state.run ? "Send when it finishes" : "Send"}>
                <ArrowUpIcon />
              </InputGroupButton>
            )}
          </span>
        </InputGroupAddon>
      </InputGroup>
      </div>
      {(note || slash.error || attach.problem) && <p className="px-2 text-xs text-destructive">{note || slash.error || attach.problem}</p>}
    </div>
  )
}
