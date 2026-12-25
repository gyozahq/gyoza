import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router"

import { Section } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"

const useLearningOn = () => useQuery({ queryKey: ["learning-on"], queryFn: gyoza.learningState })

/** One line on a screen that needs learning, while it is off. */
export function LearningOff() {
  const state = useLearningOn()
  if (state.data?.on !== false) return null
  return <p className="text-sm text-muted-foreground">Learning is off. <Link to="/settings/general" className="underline underline-offset-4">Turn it on in Settings</Link>.</p>
}

export function LearningSettings() {
  const state = useLearningOn()
  const queries = useQueryClient()
  const [email, setEmail] = useState("")
  const [key, setKey] = useState("")
  const [endpoint, setEndpoint] = useState("")
  const turnOn = useMutation({
    mutationFn: () => gyoza.turnOnLearning(email, key, endpoint),
    onSuccess: () => { setKey(""); void queries.invalidateQueries() },
  })
  if (!state.data) return null
  return (
    <Section title="Learning">
      {state.data.on ? <p className="text-sm text-muted-foreground">Learning is on.</p> : (
        <form className="flex max-w-md flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (!turnOn.isPending) turnOn.mutate() }}>
          <p className="text-sm text-muted-foreground">
            Gyoza can learn from your chats and keep what it learns across your Macs. That is stored in your own LangSmith account, along with
            traces of your chats, and the lessons are written and tested on your plan, also at night. To get a key, sign up at smith.langchain.com
            (the free plan works), open Settings, then API Keys, then Create API Key.
          </p>
          <Input type="email" required aria-label="Your email" placeholder="Your email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input type="password" required aria-label="LangSmith API key" placeholder="LangSmith API key" value={key} onChange={(e) => setKey(e.target.value)} />
          <Input aria-label="Regional address" placeholder="Regional address, only if you have one: https://eu.api.smith.langchain.com" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
          <Button type="submit" size="sm" className="self-start" disabled={turnOn.isPending}>{turnOn.isPending && <Spinner />} Turn on learning</Button>
          {turnOn.isError && <p role="alert" className="text-sm text-destructive">{String(turnOn.error)}</p>}
        </form>
      )}
      {turnOn.data?.failed.map((line) => <p key={line} className="text-sm text-wait">{line}</p>)}
    </Section>
  )
}
