import { ArrowUpIcon, ChevronDownIcon, EyeIcon, PencilIcon, SquareIcon } from "lucide-react"
import { useState } from "react"

import { useLimits, usePlans } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import type { Tool } from "@/lib/gyoza"

type Access = "edit" | "plan"
export type Message = { text: string; tool: Tool; model: string; access: Access }

const ACCESS = { edit: ["Can edit files", PencilIcon], plan: ["Read only", EyeIcon] } as const

export function Composer({ placeholder, tool, initial, running, onSend, onStop, children }: {
  placeholder: string
  tool?: Tool // a thread stays with the agent it started with
  initial?: Message // what the thread was started with, so a reply keeps its model and access
  running?: boolean
  onSend: (m: Message) => void
  onStop?: () => void
  children?: React.ReactNode
}) {
  const plans = usePlans()
  const limits = useLimits()
  const [text, setText] = useState("")
  const [pick, setPick] = useState<{ tool: Tool; model: string } | undefined>(initial && { tool: initial.tool, model: initial.model })
  const [access, setAccess] = useState<Access>(initial?.access ?? "edit")

  const offered = plans.data?.filter((p) => p.signed_in && (!tool || p.tool === tool)) ?? []
  const chosen = pick ?? { tool: tool ?? offered[0]?.tool ?? "claude", model: offered[0]?.models[0]?.id ?? "" }
  const model = offered.flatMap((p) => p.models.map((m) => ({ ...m, tool: p.tool }))).find((m) => m.id === chosen.model && m.tool === chosen.tool)
  const [label, Icon] = ACCESS[access]

  const send = () => {
    if (!text.trim() || running) return
    onSend({ text: text.trim(), access, ...chosen })
    setText("")
  }

  return (
    <InputGroup className="rounded-2xl bg-card shadow-sm has-[[data-slot=input-group-control]:focus-visible]:border-foreground/25 has-[[data-slot=input-group-control]:focus-visible]:ring-0! dark:bg-card">
      <InputGroupTextarea
        autoFocus
        className="max-h-56 min-h-12 px-4 pt-3.5 text-[15px]"
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          send()
        }}
      />
      <InputGroupAddon align="block-end" className="gap-1 px-2.5 pb-2.5">
        {children}
        <DropdownMenu>
          <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
            <ToolLogo tool={chosen.tool} /> {model?.name ?? "Model"} <ChevronDownIcon className="opacity-50" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            {offered.map((p, n) => (
              <DropdownMenuRadioGroup key={p.tool} value={`${chosen.tool}:${chosen.model}`}
                onValueChange={(v: string) => setPick({ tool: p.tool, model: v.slice(p.tool.length + 1) })}>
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
          <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
            <Icon /> {label}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <DropdownMenuGroup>
              {Object.entries(ACCESS).map(([key, [name, AccessIcon]]) => (
                <DropdownMenuItem key={key} onClick={() => setAccess(key as Access)}>
                  <AccessIcon /> {name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {running ? (
          <InputGroupButton size="icon-sm" variant="default" className="ml-auto rounded-full" onClick={onStop} aria-label="Stop">
            <SquareIcon className="size-3 fill-current" />
          </InputGroupButton>
        ) : (
          <InputGroupButton size="icon-sm" variant="default" className="ml-auto rounded-full transition-opacity aria-disabled:opacity-30" aria-disabled={!text.trim()} onClick={send} aria-label="Send">
            <ArrowUpIcon />
          </InputGroupButton>
        )}
      </InputGroupAddon>
    </InputGroup>
  )
}
