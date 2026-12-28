import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Section } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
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

/** One button to start, and LangSmith for people who want it. */
function TurnOn() {
  const queries = useQueryClient()
  const [email, setEmail] = useState("")
  const [key, setKey] = useState("")
  const [endpoint, setEndpoint] = useState("")
  const turnOn = useMutation({
    mutationFn: (own: boolean) => own ? gyoza.turnOnLearning(email, key, endpoint) : gyoza.turnOnLearning(),
    onSuccess: () => { setKey(""); void queries.invalidateQueries() },
  })
  return (
    <div className="flex max-w-lg flex-col items-start gap-3">
      <p className="text-sm text-muted-foreground">
        Correct an agent once, and your next chats know it. Gyoza reads your chats with your own plan, also at night, which uses some of
        its limit. What it learns is kept on this Mac.
      </p>
      <Button size="sm" disabled={turnOn.isPending} onClick={() => turnOn.mutate(false)}>{turnOn.isPending && <Spinner />} Turn on learning</Button>
      <Collapsible className="w-full">
        <CollapsibleTrigger className="text-xs text-muted-foreground underline underline-offset-4">Keep it in LangSmith instead</CollapsibleTrigger>
        <CollapsibleContent>
          <form className="flex flex-col gap-2 pt-3" onSubmit={(e) => { e.preventDefault(); if (!turnOn.isPending) turnOn.mutate(true) }}>
            <p className="text-sm text-muted-foreground">Works across your Macs. Your chats and what Gyoza learns are saved in your own LangSmith account.</p>
            <Input type="email" required aria-label="Your email" placeholder="Your email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Input type="password" required aria-label="LangSmith API key" placeholder="LangSmith API key" value={key} onChange={(e) => setKey(e.target.value)} />
            <Input aria-label="Regional address" placeholder="Regional address, only if you have one" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
            <Button type="submit" variant="outline" size="sm" className="self-start" disabled={turnOn.isPending}>Use LangSmith</Button>
          </form>
        </CollapsibleContent>
      </Collapsible>
      {turnOn.isError && <p role="alert" className="text-sm text-destructive">{String(turnOn.error)}</p>}
      {turnOn.data?.failed.map((line) => <p key={line} className="text-sm text-wait">{line}</p>)}
    </div>
  )
}

/** The way to turn learning on, on a screen that needs it. */
export function LearningOff() {
  return useLearningOn().data?.on === false ? <TurnOn /> : null
}

export function LearningSettings() {
  const { state, turn } = useLearningToggle()
  if (!state.data) return null
  return (
    <Section title="Learning">
      {state.data.on ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">Learning is on. What Gyoza learns is kept {state.data.local ? "on this Mac" : "in your LangSmith account"}.</p>
          <Button size="sm" variant="outline" disabled={turn.isPending} onClick={() => turn.mutate(false)}>{turn.isPending && <Spinner />} Turn off learning</Button>
          {turn.isError && <p role="alert" className="text-sm text-destructive">{String(turn.error).replace(/^Error: /, "")}</p>}
        </div>
      ) : <TurnOn />}
    </Section>
  )
}
