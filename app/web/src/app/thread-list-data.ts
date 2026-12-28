import { useQuery } from "@tanstack/react-query"

import { gyoza, type Chat } from "@/lib/gyoza"

/** A list as it is shown: archived threads left out, pinned ones first, then the newest. */
export const inOrder = (chats: Chat[]) =>
  chats.filter((c) => !c.archived).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.time - a.time)

export const useUsed = () => useQuery({ queryKey: ["used"], queryFn: gyoza.used, staleTime: 60_000, retry: false })
