import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpIcon, ChevronDownIcon, EyeIcon, GlobeIcon, PaperclipIcon, PencilIcon, SlidersHorizontalIcon, SquareIcon, UnlockIcon, XIcon } from "lucide-react"
import { useLocation } from "react-router"

import { Attachments, useAttach } from "@/app/attachments"
import { useLimits, usePlans } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { addFiles, drain, stop, ticketIn, ticketModel, update, useThreadState, type Access, type Message, type Settings } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item"
import { gyoza, isCopy, type Tool } from "@/lib/gyoza"

export type { Message }

const ACCESS = {
  plan: ["Plan", "Reads and proposes; changes nothing", EyeIcon],
  edit: ["Edit files", "Changes files in this folder", PencilIcon],
  full: ["Full access", "Can run anything, inside or outside the folder", UnlockIcon],
} as const
const word = (effort: string) => (!effort ? "Default" : effort === "xhigh" ? "Extra high" : effort[0].toUpperCase() + effort.slice(1))
const levelsOf = (plan: { efforts?: string[] } | undefined, model: { efforts?: string[] } | undefined) =>
  (model?.efforts?.length ? model.efforts : plan?.efforts) ?? []
const extrasOf = (model: Record<string, unknown> | undefined) =>
  Object.entries(model ?? {}).filter(([key, value]) => key !== "id" && key !== "name" && key !== "efforts" && value != null && value !== "")
// The last picks, under the same names the previous screens used.
const kept = (key: string) => localStorage.getItem(key) ?? undefined
const keptPick = (tool: Tool): { model?: string; effort?: string } => JSON.parse(kept(`pick:${tool}`) ?? "{}")

export function Composer({ placeholder, thread, tool: started, folder = "", onSend, children }: {
  placeholder: string
  thread?: string // which thread this box belongs to; other pages are told apart by their address
  tool?: Tool // a thread stays with the agent it started with
  folder?: string
  onSend: (m: Message) => void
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
  const chosen = plan?.models.find((m) => m.id === model)
  const effortWanted = picked.effort ?? keptPick(tool).effort ?? ""
  const effort = levelsOf(plan, chosen).includes(effortWanted) ? effortWanted : ""
  const access: Access = state.settings.access ?? (kept("pick:access") as Access | undefined) ?? "edit"
  const browser = tool === "claude" && (state.settings.browser ?? !!kept(`browser:${state.session || key}`))
  const own = !started && (state.settings.own ?? kept("ownCopy") === "1")
  const without = state.settings.without ?? kept("pick:without")?.split(",").filter(Boolean) ?? []
  const [accessName, , AccessIcon] = ACCESS[access]

  const choose = (patch: Partial<Settings>) => update(key, { settings: { ...state.settings, ...patch } })
  const [pickProblem, setPickProblem] = useState("")
  const pickModel = (to: Tool, id: string, level?: string) => {
    const next = offered.find((p) => p.tool === to)
    const chosenModel = next?.models.find((m) => m.id === id)
    const allowed = levelsOf(next, chosenModel)
    const wanted = level ?? keptPick(to).effort ?? ""
    const nextEffort = allowed.includes(wanted) ? wanted : ""
    choose({ tool: to, model: id, effort: nextEffort })
    if (!started) localStorage.setItem("pick:last", to)
    localStorage.setItem(`pick:${to}`, JSON.stringify({ ...keptPick(to), ...(ticket ? {} : { model: id }), effort: nextEffort }))
    if (ticket) {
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

  const ready = !!state.draft.trim() && !attach.saving
  const send = () => {
    if (!ready) return
    const files = state.files
    update(key, { draft: "", files: [] })
    onSend({ text: state.draft.trim(), files, tool, model, effort, access, browser, own, without: started || tool !== "claude" ? [] : without })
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
              <ToolLogo tool={tool} /> {plan?.models.find((m) => m.id === model)?.name ?? (model || "Model")}{effort ? ` · ${word(effort)}` : ""} <ChevronDownIcon className="opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              {offered.map((p, n) => (
                <DropdownMenuGroup key={p.tool}>
                  {n > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="flex justify-between gap-4 font-normal">
                    {p.name}
                    {limits.data?.[p.tool] && <span className="text-wait">{limits.data[p.tool]!.text.replace(/^.*reached, /, "")}</span>}
                  </DropdownMenuLabel>
                  {p.models.map((m) => {
                    const levels = levelsOf(p, m)
                    const extras = extrasOf(m)
                    return (
                      <DropdownMenuSub key={m.id}>
                        <DropdownMenuSubTrigger onClick={() => pickModel(p.tool, m.id)}>
                          <ToolLogo tool={p.tool} /> {m.name}
                          {p.tool === tool && m.id === model && effort ? <span className="ml-auto text-xs text-muted-foreground">{word(effort)}</span> : null}
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-44">
                          <DropdownMenuRadioGroup value={p.tool === tool && m.id === model ? effort : ""} onValueChange={(v: string) => pickModel(p.tool, m.id, v)}>
                            <DropdownMenuLabel className="font-normal">Thinking</DropdownMenuLabel>
                            {["", ...levels].map((e) => <DropdownMenuRadioItem closeOnClick key={e} value={e}>{word(e)}</DropdownMenuRadioItem>)}
                          </DropdownMenuRadioGroup>
                          {extras.map(([key, value]) => Array.isArray(value) ? (
                            <DropdownMenuGroup key={key}>
                              <DropdownMenuLabel className="font-normal">{word(key)}</DropdownMenuLabel>
                              {value.map((item) => {
                                const id = typeof item === "object" && item && "id" in item ? String((item as { id: unknown }).id) : String(item)
                                const label = typeof item === "object" && item && "name" in item ? String((item as { name: unknown }).name) : String(item)
                                return <DropdownMenuItem key={id} onClick={() => pickModel(p.tool, m.id)}>{label}</DropdownMenuItem>
                              })}
                            </DropdownMenuGroup>
                          ) : (
                            <DropdownMenuLabel key={key} className="flex justify-between gap-4 font-normal">{word(key)}<span>{String(value)}</span></DropdownMenuLabel>
                          ))}
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    )
                  })}
                </DropdownMenuGroup>
              ))}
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
      {attach.problem && <p className="px-2 text-xs text-destructive">{attach.problem}</p>}
      {pickProblem && <p className="px-2 text-xs text-destructive">{pickProblem}</p>}
    </div>
  )
}
