import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { gyoza } from "@/lib/gyoza"

export const useLearningOn = (enabled = true) => useQuery({ queryKey: ["learning-on"], queryFn: gyoza.learningState, enabled })

/** Turns learning on with the defaults, or stops its scheduled runs. */
export function useLearningToggle(enabled = true) {
  const queries = useQueryClient()
  const state = useLearningOn(enabled)
  const turn = useMutation({
    mutationFn: async (on: boolean) => {
      if (on) return await gyoza.turnOnLearning()
      await gyoza.turnOffLearning()
      return []
    },
    onSuccess: () => void queries.invalidateQueries(),
  })
  return { state, on: !!state.data?.on, turn }
}
