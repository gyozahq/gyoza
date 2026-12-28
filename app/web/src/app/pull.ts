import { useQuery, useQueryClient } from "@tanstack/react-query"

import { gyoza } from "@/lib/gyoza"

/** The pull request of a folder's current branch, if it has one. */
export function usePullStatus(folder: string, branch: string, enabled = true) {
  return useQuery({
    queryKey: ["pull", folder, branch], queryFn: () => gyoza.pullStatus(folder),
    refetchInterval: 60000, retry: false, enabled,
  })
}

/** A thread's pull request watch, with a way to turn it on or off. */
export function usePrWatch(thread: string, enabled = true) {
  const queries = useQueryClient()
  const query = useQuery({
    queryKey: ["pr-watch", thread], queryFn: () => gyoza.prWatch(thread),
    refetchInterval: 60000, retry: false, enabled,
  })
  const turn = (on: boolean) =>
    gyoza.prWatch(thread, on).then(() => void queries.invalidateQueries({ queryKey: ["pr-watch", thread] }))
  return { ...query, turn }
}
