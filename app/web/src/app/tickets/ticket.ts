import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CircleCheckIcon, CircleDashedIcon, CircleDotIcon, CircleIcon } from "lucide-react"
import { useNavigate } from "react-router"

import { recent, threadPath, useProjects } from "@/app/data"
import { gyoza, type Ticket, type TicketThread, type Tool } from "@/lib/gyoza"

export const STATUS = {
  review: ["To review", CircleDotIcon, "text-wait"], doing: ["Working", CircleDashedIcon, "text-live"],
  todo: ["To do", CircleIcon, "text-muted-foreground"], done: ["Done", CircleCheckIcon, "text-good"],
} as const

/** A folder's tickets, or all of them when the folder is empty. */
export const useTicketList = (folder: string) =>
  useQuery({ queryKey: ["tickets", folder], queryFn: () => gyoza.tickets(folder), refetchInterval: 10_000 })

/** The model a ticket's runs use: its own if it is one of this agent's, else the default (as in tickets.py). */
export function ticketModel(model: string, tool: Tool) {
  const owner = /^(claude|opus|sonnet|haiku|fable)/.test(model) ? "claude" : model?.startsWith("grok") ? "grok" : "codex"
  return model && owner === tool ? model : tool === "claude" ? "sonnet" : ""
}

/** Every thread the ticket has had, oldest first. Old records stored one thread per agent. */
export function ticketThreads(t: Ticket): TicketThread[] {
  const out: TicketThread[] = [], seen = new Set<string>()
  const add = (agent: string, chat = "", session = "") => {
    if (!chat || seen.has(chat)) return
    seen.add(chat)
    out.push({ agent, session, chat })
  }
  for (const item of t.history ?? []) add(item.agent, item.chat, item.session)
  for (const [agent, entry] of Object.entries(t.threads ?? {}))
    for (const x of Array.isArray(entry) ? entry : [entry]) add(agent, x.chat, x.session)
  if (t.chat) add(t.chat.split(":")[0] || t.agent, t.chat)
  return out
}

/** The ticket's thread: the one saved on it, or the newest one in its copy while the first run goes. */
export function useTicketThread() {
  const chats = recent(useProjects().data)
  return (t: Ticket) => t.chat || ticketThreads(t).at(-1)?.chat || (t.copy && chats.find((c) => c.cwd === t.copy)?.id) || ""
}

/** Gives the ticket its own copy of the repo and sends it to its agent in a new thread. */
export function useStartTicket() {
  const navigate = useNavigate()
  const queries = useQueryClient()
  return async (ticket: Ticket) => {
    const tool = (ticket.agent || "claude") as Tool
    const begun = await gyoza.beginTicket(ticket.id)
    queries.invalidateQueries({ queryKey: ["tickets"] })
    navigate(threadPath({ id: `new:${crypto.randomUUID()}` }), {
      state: { text: begun.prompt, tool, model: ticketModel(ticket.model, tool), access: tool !== "grok" && localStorage.getItem("pick:access") === "ask" ? "ask" : "edit", folder: begun.copy },
    })
  }
}
