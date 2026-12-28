import { useQuery } from "@tanstack/react-query"
import { useParams } from "react-router"
import { Streamdown } from "streamdown"

import { Page } from "@/app/page"
import { chatTitle, gyoza } from "@/lib/gyoza"

/** A chat a teammate shared, to read. */
export function SharedPage() {
  const { id = "" } = useParams()
  const chat = useQuery({ queryKey: ["shared", id], queryFn: () => gyoza.sharedChat(id) })
  const text = chat.data?.text?.replace(/^# .*\n+/, "")
  return (
    <Page title={chat.data?.title ? chatTitle(chat.data.title) : "Shared chat"} about={chat.data?.by && `Shared by ${chat.data.by}`}>
      {text ? <Streamdown className="text-[0.9375rem] leading-relaxed">{text}</Streamdown>
        : <p className="text-sm text-muted-foreground">{chat.isPending ? "Loading…" : chat.isError ? "Gyoza could not read this chat." : "This chat is no longer shared."}</p>}
    </Page>
  )
}
