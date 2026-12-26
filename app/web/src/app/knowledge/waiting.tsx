import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { needsYes, useLevels, useWaiting, waitingId, whereName, why, type NotNow } from "@/app/knowledge/data"
import { Lines } from "@/app/knowledge/diff"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Rows } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Item, ItemContent, ItemDescription, ItemFooter, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { gyoza, type Waiting } from "@/lib/gyoza"

function ask(w: Waiting) {
  const n = `${w.files.length} ${w.files.length === 1 ? "change" : "changes"}`
  if (w.kind === "untested") return `${n} will be checked tonight. Your agents already read ${w.files.length === 1 ? "it" : "them"}, marked as being tried.`
  if (w.kind === "test")
    return `${n} to check before sharing. The check runs tonight on ${w.cases ?? "some"} past chats${w.tokens ? ` and uses about ${(w.tokens / 1e6).toFixed(1)}M tokens of your plan` : ""}.`
  return `${n} passed the check and can be shared.${w.unjudged ? ` The check could not judge: ${w.unjudged}` : ""}`
}

function Card({ w, onLater, onDone }: { w: Waiting; onLater: () => void; onDone: (text: string) => void }) {
  const queries = useQueryClient()
  const levels = useLevels()
  const approve = useMutation({
    mutationFn: () => gyoza.approve(w),
    onSuccess: async (reply) => {
      onDone(reply.startsWith("OK.") ? "Approved. The check runs tonight, and you decide again after it."
        : reply.startsWith("Approved") ? "Approved. It is shared now." : reply)
      await queries.invalidateQueries({ queryKey: ["knowledge"] })
    },
  })
  const level = levels.data?.find((l) => l.scope === w.scope)
  const changes = w.changes?.length ? w.changes : w.files.map((path) => ({
    path, before: "", after: level?.files.find((f) => f.path === path)?.content ?? "",
  }))
  return (
    <Item size="sm" className="rounded-none">
      <ItemContent className="min-w-0 gap-3">
        <ItemTitle>{whereName(w.scope)}</ItemTitle>
        <ItemDescription className="line-clamp-none">{ask(w)}</ItemDescription>
        {changes.map((c) => (
          <div key={c.path} className="flex flex-col gap-1.5">
            <p className="font-mono text-xs">{c.path}</p>
            {c.before || c.after
              ? <Lines before={c.before} after={c.after} />
              : <p className="text-xs text-muted-foreground">This file is gone.</p>}
          </div>
        ))}
      </ItemContent>
      {needsYes(w) && (
        <ItemFooter className="justify-end">
          {approve.isError && <span className="mr-auto text-xs text-destructive" title={why(approve.error)}>Could not approve. Try again.</span>}
          <Button variant="ghost" size="sm" onClick={onLater}>Not now</Button>
          <Button size="sm" disabled={approve.isPending} onClick={() => approve.mutate()}>{approve.isPending && <Spinner />} Approve</Button>
        </ItemFooter>
      )}
    </Item>
  )
}

export function WaitingList({ notNow }: { notNow: NotNow }) {
  const waiting = useWaiting()
  const [done, setDone] = useState("")
  const shown = (waiting.data ?? []).filter((w) => !notNow.isLater(w))
  const put = (waiting.data?.length ?? 0) - shown.length

  return (
    <Loaded view={waiting} what="what is waiting">
      {done && <p className="text-sm text-good" role="status">{done}</p>}
      {shown.length ? (
        <Rows>
          {shown.map((w) => <Card key={waitingId(w)} w={w} onLater={() => notNow.putOff(w)} onDone={setDone} />)}
        </Rows>
      ) : <Nothing title="Nothing needs your yes" about="Before Gyoza shares something it learned, it asks you here." />}
      {put > 0 && <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={notNow.bringBack}>Show {put} you put off</Button>}
    </Loaded>
  )
}
