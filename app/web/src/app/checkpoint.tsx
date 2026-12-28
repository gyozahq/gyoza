import { useQuery } from "@tanstack/react-query"
import { ArrowRightLeftIcon, ChevronRightIcon } from "lucide-react"
import { useState } from "react"

import { useHandover, usePlans } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import type { Access } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { gyoza, type Tool } from "@/lib/gyoza"

const SECTIONS = [["Decisions", "decisions"], ["Files touched", "files"], ["Next steps", "next"]] as const

/** A full thread's checkpoint above the message box, and the action that continues it in a fresh thread
 * on any signed-in tool, seeded from the checkpoint. */
export function CheckpointBar({ chat, folder, tool, access, used }: { chat: string; folder: string; tool: Tool; access: Access; used: number }) {
  const point = useQuery({ queryKey: ["checkpoint", chat, used], queryFn: () => gyoza.threadCheckpoint(chat) })
  const plans = usePlans()
  const handover = useHandover()
  const [problem, setProblem] = useState("")
  const tools = (plans.data ?? []).filter((p) => p.signed_in || p.models.some((m) => m.id.includes("/")))
  const cp = point.data
  if (!cp) return null
  const go = (to: Tool) => {
    setProblem("")
    handover(chat, folder, to, access).catch((e: unknown) => setProblem(String(e).replace(/^Error: /, "")))
  }
  return (
    <Collapsible className="mx-2 rounded-xl border text-xs" data-checkpoint="">
      <div className="flex items-center gap-2 py-1 pr-1 pl-2.5">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left text-muted-foreground">
          <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
          <span className="shrink-0 text-foreground">{cp.saved ? "Checkpoint saved" : "Checkpoint"}</span>
          <span className="truncate">{cp.goal}</span>
        </CollapsibleTrigger>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="shrink-0" />}>
            <ArrowRightLeftIcon /> Continue in a fresh thread
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="font-normal text-muted-foreground">Starts from this checkpoint</DropdownMenuLabel>
              {tools.map((p) => (
                <DropdownMenuItem key={p.tool} onClick={() => go(p.tool)}>
                  <ToolLogo tool={p.tool} /> {p.name}{p.tool === tool && <span className="ml-auto text-muted-foreground">Same tool</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <CollapsibleContent className="flex flex-col gap-2 border-t px-3 py-2">
        {SECTIONS.map(([head, key]) => !!cp[key].length && (
          <div key={key}>
            <p className="text-muted-foreground">{head}</p>
            <ul className="list-disc pl-4">{cp[key].map((x) => <li key={x} className="break-words">{x}</li>)}</ul>
          </div>
        ))}
      </CollapsibleContent>
      {problem && <p className="px-2.5 pb-1.5 text-destructive">{problem}</p>}
    </Collapsible>
  )
}
