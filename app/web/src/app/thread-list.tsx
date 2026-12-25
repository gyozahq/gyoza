import { Link } from "react-router"

import { threadPath } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { ago, isLive, type Chat } from "@/lib/gyoza"

export function ThreadList({ chats }: { chats: Chat[] }) {
  return (
    <Rows>
      {chats.map((c) => (
        <Item key={c.id} size="sm" className="rounded-none" render={<Link to={threadPath(c)} />}>
          <ItemMedia variant="icon"><ToolLogo tool={c.tool} /></ItemMedia>
          <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{c.title || "Untitled"}</ItemTitle></ItemContent>
          <ItemActions className="text-xs text-muted-foreground">{isLive(c) ? <Spinner /> : ago(c.time)}</ItemActions>
        </Item>
      ))}
    </Rows>
  )
}
