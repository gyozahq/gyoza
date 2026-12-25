import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { entries, fileTitle, needsYes, useLevels, useWaiting, waitingId, whereName, why, type Entry, type NotNow } from "@/app/knowledge/data"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Reader } from "@/app/knowledge/reader"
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

function Card({ w, open, onLater, onDone }: { w: Waiting; open: (path: string) => void; onLater: () => void; onDone: (text: string) => void }) {
  const queries = useQueryClient()
  const approve = useMutation({
    mutationFn: () => gyoza.approve(w),
    onSuccess: async (reply) => {
      onDone(reply.startsWith("OK.") ? "Approved. The check runs tonight, and you decide again after it."
        : reply.startsWith("Approved") ? "Approved. It is shared now." : reply)
      await queries.invalidateQueries({ queryKey: ["knowledge"] })
    },
  })
  return (
    <Item size="sm" className="rounded-none">
      <ItemContent className="min-w-0">
        <ItemTitle>{whereName(w.scope)}</ItemTitle>
        <ItemDescription className="line-clamp-none">{ask(w)}</ItemDescription>
        <div className="flex flex-wrap gap-1.5 pt-1">
          {w.files.map((f) => <Button key={f} variant="outline" size="xs" onClick={() => open(f)}>{fileTitle(f)}</Button>)}
        </div>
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
  const levels = useLevels()
  const [open, setOpen] = useState<Entry>()
  const [done, setDone] = useState("")
  const shown = (waiting.data ?? []).filter((w) => !notNow.isLater(w))
  const put = (waiting.data?.length ?? 0) - shown.length
  const read = (scope: string, path: string) => {
    const level = levels.data?.find((l) => l.scope === scope)
    setOpen((level && entries(level).find((e) => e.path === path))
      || { key: path, scope, kind: "Change", title: fileTitle(path), about: "", text: level?.files.find((f) => f.path === path)?.content ?? "" })
  }

  return (
    <Loaded view={waiting} what="what is waiting">
      {done && <p className="text-sm text-good" role="status">{done}</p>}
      {shown.length ? (
        <Rows>
          {shown.map((w) => <Card key={waitingId(w)} w={w} open={(f) => read(w.scope, f)} onLater={() => notNow.putOff(w)} onDone={setDone} />)}
        </Rows>
      ) : <Nothing title="Nothing needs your yes" about="Before Gyoza shares something it learned, it asks you here." />}
      {put > 0 && <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={notNow.bringBack}>Show {put} you put off</Button>}
      <Reader entry={open} onClose={() => setOpen(undefined)} />
    </Loaded>
  )
}
