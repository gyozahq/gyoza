import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useContext, useEffect, useState } from "react"
import { Link, useNavigate, useParams } from "react-router"

import { setConversationTitle } from "@/app/conversation-title"
import { recent, useProjects } from "@/app/data"
import { InPane } from "@/app/pane-focus"
import { cloudLabel } from "@/app/settings/cloud-list"
import { AgentConversationPane } from "@/components/agent-conversation-pane"
import { conversationFromRows, participantsOf } from "@/lib/conversation"
import { chatTitle, gyoza, type Member } from "@/lib/gyoza"

const PAGE = 50

const label = (id: string) => (id === "you" ? "You" : id === "claude" ? "Claude Code" : id === "codex" ? "Codex" : cloudLabel(id))

/** The page an agent has, only where the engine says this computer or the team holds it. */
function homeOf(id: string, members: Member[] | undefined) {
  const found = members?.find((m) => m.name === id)
  if (found?.where === "this Mac" || found?.where === "cloud") return `/personal/${encodeURIComponent(id)}`
  if (found?.where === "always-on agent") return `/agent/${encodeURIComponent(id)}`
  return undefined
}

/** One conversation between two agents about one task, drawn full width or beside the thread it came from. */
export function ConversationPage() {
  const { id = "" } = useParams()
  const navigate = useNavigate()
  const inPane = useContext(InPane)
  const [limit, setLimit] = useState(PAGE)
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 })
  const members = useQuery({ queryKey: ["team"], queryFn: gyoza.team })
  const projects = useProjects()
  const rows = useQuery({
    queryKey: ["team-messages", "conversation", id, limit],
    queryFn: () => gyoza.teamMessages({ root: id, limit: limit + 1 }),
    placeholderData: keepPreviousData,
    retry: 1,
    refetchInterval: 5_000,
    enabled: !!id,
  })
  const fetched = (rows.data ?? []).filter((m) => (m.root ?? m.id) === id)
  const shown = fetched.slice(-limit)
  const first = shown.find((m) => m.id === id) ?? shown[0]
  const me = workspace.data?.me.name ?? ""
  const participants = first ? participantsOf(first, [me, ...(workspace.data?.members ?? []).flatMap((m) => (m.you && m.person ? [m.person] : []))], label, (m) => homeOf(m, members.data), (h) => workspace.data?.members.find((m) => m.person === h)?.name) : undefined
  const chat = first?.origin_thread ? recent(projects.data).find((c) => c.id === first.origin_thread) : undefined
  const title = participants ? `${participants[0].name} and ${participants[1].name}` : ""
  useEffect(() => { if (title) setConversationTitle(id, title) }, [id, title])

  const back = () => (history.state?.idx > 0 ? navigate(-1) : navigate("/team/org"))
  const failed = rows.isError && !shown.length
  if (!failed && (!participants || !first)) {
    if (rows.isPending || workspace.isPending) return <PaneFrame><p role="status" className="text-sm text-muted-foreground">Loading the conversation</p></PaneFrame>
    return (
      <PaneFrame>
        <p className="text-sm text-muted-foreground">This conversation is not here. It may belong to another computer, or its first message has not synced yet.</p>
        <Link className="text-sm underline underline-offset-4" to="/team/org">Back to Team</Link>
      </PaneFrame>
    )
  }
  if (failed || !participants) {
    return (
      <PaneFrame>
        <p role="alert" className="text-sm text-destructive">{rows.error instanceof Error ? rows.error.message.replace(/^Error: /, "") : "Gyoza could not read this conversation."}</p>
        <Link className="text-sm underline underline-offset-4" to="/team/org">Back to Team</Link>
      </PaneFrame>
    )
  }
  return (
    <div className={inPane ? "h-full" : "h-full max-md:pt-12"}>
      <AgentConversationPane
        conversationId={id}
        origin={chat ? { threadId: chat.id, title: chatTitle(chat.title), href: `/thread/${encodeURIComponent(chat.id)}` } : undefined}
        participants={participants}
        start={first && first.id === id ? { by: first.from === participants[0].id ? participants[0].name : participants[1].name, at: new Date(first.at * 1000).toISOString() } : undefined}
        messages={conversationFromRows(shown, id)}
        hasMore={fetched.length > limit}
        status={rows.isError ? "error" : rows.isPlaceholderData ? "loading" : "ready"}
        errorText={rows.error instanceof Error ? rows.error.message.replace(/^Error: /, "") : undefined}
        onLoadMore={() => setLimit(limit + PAGE)}
        onOpenAgent={(href) => navigate(href)}
        onNavigate={(href) => navigate(href)}
        onClose={inPane ? undefined : back}
      />
    </div>
  )
}

function PaneFrame({ children }: { children: React.ReactNode }) {
  return <div data-page="" className="flex h-full flex-col items-start gap-3 overflow-y-auto px-6 pt-8 max-md:pt-14">{children}</div>
}
