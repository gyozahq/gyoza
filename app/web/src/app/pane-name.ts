import { teamName } from "@/app/knowledge/data"
import { chatTitle, type Chat, type Project } from "@/lib/gyoza"
import { conversationTitle } from "@/app/conversation-title"
import type { Pane } from "@/lib/layout"

export const chatId = (p: Pane) => p.kind === "page" && p.path.startsWith("/thread/") ? decodeURIComponent(p.path.slice(8)) : ""

const last = (path: string) => path.split("/").filter(Boolean).pop() ?? ""

/** What a pane is called, in its header and in the sidebar. */
export function paneName(p: Pane, chats: Chat[]) {
  const id = chatId(p)
  if (id) return chatTitle(chats.find((c) => c.id === id)?.title || (id.startsWith("new:") ? "New chat" : "Chat"))
  if (p.kind === "page") {
    const [, page, rest = ""] = p.path.split("/")
    if (!page) return "Home"
    if (page === "team") return rest === "org" ? "Organization" : teamName(rest)
    if (page === "conversation") return conversationTitle(decodeURIComponent(rest))
    if (page === "agent" || page === "project") return last(decodeURIComponent(rest)) || page
    return page[0].toUpperCase() + page.slice(1)
  }
  if (p.kind === "file") return p.path?.split("/").pop() || "Files"
  return { run: "Run", changes: "Changes", terminal: "Terminal", empty: "New pane" }[p.kind]
}

/** The project a pane belongs to, or "" for a page that has none. A chat's copy counts as its project. */
export function paneProject(p: Pane, projects: Project[], fallback: string) {
  const id = chatId(p)
  const own = id ? projects.find((x) => x.chats.some((c) => c.id === id))?.path : undefined
  if (own) return own
  let folder = p.kind === "page" && p.path.startsWith("/project/") ? decodeURIComponent(p.path.slice(9)) : p.folder ?? ""
  if (p.kind !== "page" || id) folder ||= fallback
  return projects.find((x) => x.path === folder || x.chats.some((c) => c.cwd === folder))?.path ?? folder
}
