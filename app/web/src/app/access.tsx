import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Building2Icon, ChevronDownIcon, LockIcon, UsersIcon } from "lucide-react"
import { Link } from "react-router"

import { recent, threadPath, useProjects } from "@/app/data"
import { whereName } from "@/app/knowledge/data"
import { usePlaces } from "@/app/knowledge/levels-data"
import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { ago, chatTitle, gyoza, type Chat } from "@/lib/gyoza"

const useShared = () => useQuery({ queryKey: ["shared"], queryFn: gyoza.shared, retry: false, staleTime: 30_000 })

/** Who a chat is shared with: "org", "team:<name>", or "" for only you. */
function useAccess() {
  const shared = useShared().data
  return (id: string) => {
    const found = shared?.find((c) => c.id === id)
    return found ? found.with ?? "org" : ""
  }
}

export function AccessIcon({ to, className }: { to: string; className?: string }) {
  const Icon = to === "org" ? Building2Icon : to ? UsersIcon : LockIcon
  return <Icon className={className} />
}

/** Says who can see a chat, and changes it. */
export function ChatAccess({ chat }: { chat: Chat }) {
  const queries = useQueryClient()
  const access = useAccess()(chat.id)
  const teams = usePlaces().data?.teams ?? []
  const space = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 }).data?.space
  const change = useMutation({
    mutationFn: (to: string) => gyoza.shareChat(chat.id, to || "off", chatTitle(chat.title)),
    onSettled: () => queries.invalidateQueries({ queryKey: ["shared"] }),
  })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="@max-[420px]/thread:hidden" disabled={change.isPending} />}>
        <AccessIcon to={access} /> <span className="@max-[640px]/thread:sr-only">{change.isError ? "Not saved. Try again" : access ? whereName(access) : "Only you"}</span> <ChevronDownIcon className="opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Who can see this chat</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={access} onValueChange={(to) => change.mutate(to)}>
            {["", ...teams.map((t) => `team:${t}`), "org"].map((to) => (
              <DropdownMenuRadioItem closeOnClick key={to} value={to}><AccessIcon to={to} /> {to ? whereName(to) : "Only you"}</DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{space ? "The words of this chat go to your team's repo, and stay up to date there." : "You have no team yet, so it stays on this computer. Add one in Settings, Team and copies."}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The chats shared with one level, or with any. */
export function SharedChats({ to }: { to?: string }) {
  const shared = useShared()
  const chats = recent(useProjects().data)
  const list = (shared.data ?? []).filter((c) => !to || (c.with ?? "org") === to)
  if (shared.isError) return <p className="text-sm text-destructive">Gyoza could not read the shared chats.</p>
  if (!list.length) return <p className="text-sm text-muted-foreground">{shared.isPending ? "Loading…" : "No chats yet. Open a chat and choose who can see it at the top."}</p>
  return (
    <Rows>
      {list.map((c) => {
        const chat = chats.find((x) => x.id === c.id)
        return (
          <Item key={c.id} size="sm" className="rounded-none" render={<Link to={c.id.startsWith("space:") ? `/shared/${encodeURIComponent(c.id)}` : threadPath(c)} />}>
            {chat && <ItemMedia variant="icon"><ToolLogo tool={chat.tool} /></ItemMedia>}
            <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(chat?.title || c.title)}</ItemTitle></ItemContent>
            <ItemActions className="text-xs text-muted-foreground">{c.id.startsWith("space:") && <span>{c.by}</span>} {!to && <span>{whereName(c.with ?? "org")}</span>} {ago(c.at)}</ItemActions>
          </Item>
        )
      })}
    </Rows>
  )
}
