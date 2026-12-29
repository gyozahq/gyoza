import { useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { useLevels } from "@/app/knowledge/data"
import { usePlaces } from "@/app/knowledge/levels-data"
import { useLearningOn } from "@/app/learning-setup-store"
import { accountBrowser, gyoza, paired } from "@/lib/gyoza"
import { inUse, shown, watch, type Surface } from "@/lib/onboarding"

/** The advanced pages shown in their usual place: turned on, or already holding data or settings. */
export function useShown(): Surface[] {
  const used = inUse({
    levels: useLevels().data,
    learning: useLearningOn().data,
    workspace: useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 }).data,
    places: usePlaces().data,
    devices: useQuery({ queryKey: ["devices"], queryFn: gyoza.devices, retry: false, enabled: !paired }).data,
    vault: useQuery({ queryKey: ["vault"], queryFn: gyoza.vault, retry: false, enabled: !accountBrowser }).data,
  })
  const key = used.join(",")
  return useSyncExternalStore(watch, () => shown(used).join(","), () => key).split(",").filter(Boolean) as Surface[]
}
