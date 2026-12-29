import { BotIcon, DiffIcon, FileIcon, FileTextIcon, MessagesSquareIcon, PlayIcon, SquareDashedIcon, SquareTerminalIcon } from "lucide-react"

import { AgentMark, ToolLogo } from "@/app/marks"
import { chatId } from "@/app/pane-name"
import type { Chat, Tool } from "@/lib/gyoza"
import type { Pane } from "@/lib/layout"

export function PaneIcon({ pane, chats }: { pane: Pane; chats: Chat[] }) {
  if (pane.kind === "page") {
    const id = chatId(pane)
    const tool = chats.find((c) => c.id === id)?.tool ?? pane.tool as Tool | undefined
    if (id) return tool ? <ToolLogo tool={tool} /> : <BotIcon />
    if (pane.path.startsWith("/agent/")) return <AgentMark name={decodeURIComponent(pane.path.slice(7))} />
    if (pane.path.startsWith("/conversation/")) return <MessagesSquareIcon />
    return <FileTextIcon />
  }
  const Icon = { terminal: SquareTerminalIcon, changes: DiffIcon, run: PlayIcon, file: FileIcon, empty: SquareDashedIcon }[pane.kind]
  return <Icon />
}
