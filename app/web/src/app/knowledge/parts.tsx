import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router"

import { threadPath } from "@/app/data"
import { useChatByKey, why } from "@/app/knowledge/data"
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"

type View = { data: unknown; isError: boolean; error: unknown; refetch: () => unknown }

/** Loading and failure for a view. A kept copy stays on screen under the error. */
export function Loaded({ view, what, children }: { view: View; what: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-6">
      {view.isError && (
        <div className="flex items-center justify-between gap-4 text-sm" role="alert">
          <span className="text-destructive" title={why(view.error)}>Could not {view.data ? "refresh" : "load"} {what}.</span>
          <Button variant="outline" size="sm" onClick={() => view.refetch()}>Try again</Button>
        </div>
      )}
      {view.data !== undefined ? children : !view.isError && [0, 1, 2].map((n) => <Skeleton key={n} className="h-14 rounded-xl" />)}
    </div>
  )
}

export function Nothing({ title, about }: { title: string; about: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{about}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

export function From({ chat }: { chat: string }) {
  const found = useChatByKey()(chat)
  return found
    ? <Link to={threadPath(found)} className="max-w-72 truncate underline underline-offset-4 hover:text-foreground">{found.title || "Untitled"}</Link>
    : <span>An earlier chat</span>
}

/** A button that opens one line to say what is wrong. */
export function Wrong({ about, where }: { about: string; where: string }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState("")
  const send = useMutation({ mutationFn: () => gyoza.wrong(`This is wrong: "${about}". ${text.trim()}`, where) })
  if (send.isSuccess) return <span className="text-xs text-good">Thanks. Gyoza takes this into account the next time it learns.</span>
  if (!open) return <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setOpen(true)}>This is wrong</Button>
  return (
    <form className="flex basis-full flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send.mutate() }}>
      <Input autoFocus className="min-w-48 flex-1" aria-label="What is wrong" placeholder="What is wrong, or what should it be instead?"
        value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false) } }} />
      <Button type="submit" size="sm" variant="outline" disabled={!text.trim() || send.isPending}>{send.isPending && <Spinner />} Send</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      {send.isError && <span className="basis-full text-xs text-destructive" title={why(send.error)}>Could not send it. Try again.</span>}
    </form>
  )
}

/** Removes a change that is still being tried, after asking. */
export function Remove({ scope, path, title, onDone }: { scope: string; path: string; title: string; onDone?: () => void }) {
  const queries = useQueryClient()
  const drop = useMutation({
    mutationFn: () => gyoza.drop(scope, path),
    onSuccess: async () => { await queries.invalidateQueries({ queryKey: ["knowledge"] }); onDone?.() },
  })
  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger render={<Button variant="ghost" size="xs" className="text-muted-foreground" disabled={drop.isPending} />}>
          {drop.isPending && <Spinner />} Remove
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this change?</AlertDialogTitle>
            <AlertDialogDescription>“{title}” goes back to how it was before. If it is new, it is deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogCancel variant="destructive" onClick={() => drop.mutate()}>Remove</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {drop.isError && <span className="text-xs text-destructive" title={why(drop.error)}>Could not remove it.</span>}
    </>
  )
}
