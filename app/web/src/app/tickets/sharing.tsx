import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { LockIcon, UsersIcon } from "lucide-react"
import { useState } from "react"

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { gyoza } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

export const usePeople = (folder: string) => useQuery({ queryKey: ["people", folder], queryFn: () => gyoza.people(folder), staleTime: 60_000 })

/** A person as their first letters. */
export function Person({ name, className }: { name: string; className?: string }) {
  const letters = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()
  return <span title={name} aria-label={`Given to ${name}`} className={cn("grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[0.625rem] font-medium text-foreground", className)}>{letters}</span>
}

/** Shows who sees this project's tickets, and changes it. While they are shared, it keeps them up to date. */
export function Sharing({ folder }: { folder: string }) {
  const queries = useQueryClient()
  const people = usePeople(folder)
  const [asking, setAsking] = useState(false)
  const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ["people", folder] }), queries.invalidateQueries({ queryKey: ["tickets"] })])
  const share = useMutation({ mutationFn: (on: boolean) => gyoza.shareTickets(folder, on), onSuccess: () => { setAsking(false); return refresh() } })
  const on = !!people.data?.on
  const sync = useQuery({
    queryKey: ["sync", folder], enabled: on, refetchInterval: 30_000, retry: false,
    queryFn: async () => { const done = await gyoza.syncTickets(folder); await queries.invalidateQueries({ queryKey: ["tickets"] }); return done },
  })
  if (!people.data) return null
  return (
    <>
      <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => { share.reset(); setAsking(true) }}
        title={sync.isError ? String(sync.error) : undefined}>
        {on ? <UsersIcon /> : <LockIcon />} {on ? sync.isError ? "Shared, not up to date" : "Shared" : "Only you"}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{on ? "Stop sharing these tickets?" : "Share these tickets?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {on ? "This Mac stops sending and receiving changes. What is already shared stays in the repo."
                : people.data.remote ? "Everyone who can open this repo sees the title, details, status and who has each ticket. If the repo is public, that is anyone. Your threads, notes and folders stay on this Mac."
                : "This project has no remote repo yet. Put it on GitHub or another Git host first, then share."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {share.isError && <p className="text-sm text-destructive">{String(share.error).replace(/^Error: /, "")}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {(on || people.data.remote) && <AlertDialogAction disabled={share.isPending} onClick={(e) => { e.preventDefault(); share.mutate(!on) }}>
              {share.isPending ? "One moment…" : on ? "Stop sharing" : "Share"}</AlertDialogAction>}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
