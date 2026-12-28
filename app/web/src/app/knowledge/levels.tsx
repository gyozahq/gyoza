import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BotIcon, Building2Icon, ChevronDownIcon, FolderIcon, PlusIcon, Share2Icon, UserIcon, UsersIcon } from "lucide-react"
import { useState } from "react"

import { whereName, type TreeFile } from "@/app/knowledge/data"
import { useLearningToggle } from "@/app/learning-setup"
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

export const LEVELS = [
  { id: "org", name: "Organization", about: "All your people and their agents", empty: "Share a skill or domain here and everyone's agents follow it.", Icon: Building2Icon },
  { id: "team", name: "Teams", about: "People you work with, and their agents", empty: "Make a team, then share a skill or domain with it.", Icon: UsersIcon },
  { id: "project", name: "Projects", about: "Anyone working in that folder", empty: "Gyoza adds to a project as people work in it.", Icon: FolderIcon },
  { id: "person", name: "You", about: "All your agents, in every project", empty: "Chat as usual and Gyoza fills this in.", Icon: UserIcon },
  { id: "agent", name: "One agent", about: "Only Claude Code, or only Codex", empty: "Things only one of your agents needs to know go here.", Icon: BotIcon },
] as const
export type LevelId = (typeof LEVELS)[number]["id"]
export const levelOf = (scope: string) => scope.split(":")[0] as LevelId

export const usePlaces = () => useQuery({ queryKey: ["places"], queryFn: gyoza.places, staleTime: 60_000 })

/** The levels from widest to narrowest, with how much each holds. An agent reads all that apply to it. */
export function Levels({ counts, value, onChange }: { counts: (id: LevelId) => number; value: string; onChange: (id: LevelId | "") => void }) {
  return (
    <div role="group" aria-label="Who it applies to" className="grid grid-cols-5 overflow-hidden rounded-2xl glass-card max-md:grid-cols-2">
      {LEVELS.map(({ id, name, about, Icon }) => (
        <button key={id} type="button" aria-pressed={value === id} title={about} onClick={() => onChange(value === id ? "" : id)}
          className={cn("relative flex min-w-0 flex-col gap-1 border-l px-4 py-3 text-left transition-colors first:border-l-0 hover:bg-muted max-md:border-t max-md:last:col-span-2",
            value === id && "bg-muted before:absolute before:inset-x-4 before:bottom-0 before:h-[3px] before:rounded-full before:bg-yuzu")}>
          <span className="flex items-center gap-2 text-sm font-medium"><Icon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{name}</span>
            <span className={cn("ml-auto text-xs tabular-nums", !counts(id) && "text-muted-foreground")}>{counts(id)}</span></span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{about}</span>
        </button>
      ))}
    </div>
  )
}

/** Names a new team with the person in it. */
export function NewTeam({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queries = useQueryClient()
  const places = usePlaces().data
  const [name, setName] = useState("")
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40)
  const make = useMutation({
    mutationFn: () => gyoza.setTeams(places!.person, [...new Set([...places!.teams, slug])]),
    onSuccess: async () => { setName(""); onOpenChange(false); await queries.invalidateQueries({ queryKey: ["places"] }) },
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form className="contents" onSubmit={(e) => { e.preventDefault(); if (slug && places?.person) make.mutate() }}>
          <DialogHeader><DialogTitle>New team</DialogTitle><DialogDescription>You are its first member. What you share with it goes live when a member says yes.</DialogDescription></DialogHeader>
          <Input autoFocus aria-label="Team name" placeholder="Design" value={name} onChange={(e) => setName(e.target.value)} />
          {make.isError && <p className="text-sm text-destructive">The team was not made. Try again.</p>}
          <DialogFooter><Button type="submit" disabled={!slug || !places?.person || make.isPending}>Make team</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Shares one of your own skills or domains with a wider level. */
export function ShareFile({ file }: { file: TreeFile }) {
  const queries = useQueryClient()
  const places = usePlaces().data?.places ?? []
  const learning = useLearningToggle()
  const [to, setTo] = useState("")
  const [naming, setNaming] = useState(false)
  const place = places.find((p) => p.scope === to)
  const share = useMutation({ mutationFn: () => gyoza.shareKnowledge(file.path, to), onSuccess: () => queries.invalidateQueries({ queryKey: ["knowledge"] }) })
  if (levelOf(file.scope) !== "person" || !["Skills", "Domains"].includes(file.kind)) return null
  if (learning.state.data?.on === false) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Turn on learning first</span>
        <Button size="sm" variant="outline" disabled={learning.turn.isPending} onClick={() => learning.turn.mutate(false)}>
          {learning.turn.isPending && <Spinner />} Turn on learning
        </Button>
        {learning.turn.isError && <p className="text-xs text-destructive">{String(learning.turn.error).replace(/^Error: /, "")}</p>}
      </div>
    )
  }
  if (!places.length) return null
  const close = () => { setTo(""); share.reset() }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}><Share2Icon /> Share <ChevronDownIcon className="opacity-50" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {places.map((p) => <DropdownMenuItem key={p.scope} onClick={() => setTo(p.scope)}>{p.scope === "org" ? <Building2Icon /> : <UsersIcon />} {whereName(p.scope)}</DropdownMenuItem>)}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setNaming(true)}><PlusIcon /> New team</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <NewTeam open={naming} onOpenChange={setNaming} />
      <AlertDialog open={!!to} onOpenChange={(open) => { if (!open) close() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{share.isSuccess ? "Shared" : `Share ${file.name} with ${to === "org" ? "the organization" : whereName(to)}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {share.isSuccess ? share.data.text.replace(/\b(org|team:[\w-]+)\b/g, whereName)
                : `A copy goes there, and yours stays. ${place?.yes || place?.nobody ? "You approve for this level, so their agents follow it right away." : "Their agents follow it once someone who approves for that level says yes."}${file.status === "untested" ? " It is still being tried, so read it first." : ""}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {share.isError && <p className="text-sm text-destructive">{String(share.error).replace(/^Error: /, "")}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel>{share.isSuccess ? "Done" : "Cancel"}</AlertDialogCancel>
            {!share.isSuccess && <Button disabled={share.isPending} onClick={() => share.mutate()}>{share.isPending ? "Sharing…" : "Share"}</Button>}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
