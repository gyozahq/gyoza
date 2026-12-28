import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArchiveIcon, ArchiveRestoreIcon, EllipsisIcon, FolderInputIcon, GitForkIcon, PencilIcon, PinIcon, PinOffIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router"

import { needClass, needOf, needWords, useNeeds } from "@/app/attention"
import { isLoose, threadPath, useForkThread, useProjects } from "@/app/data"
import { ToolLogo } from "@/app/marks"
import { Rows } from "@/app/page"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { ago, chatTitle, gyoza, isCopy, isLive, usedText, type Chat } from "@/lib/gyoza"

/** A list as it is shown: archived threads left out, pinned ones first, then the newest. */
export const inOrder = (chats: Chat[]) =>
  chats.filter((c) => !c.archived).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.time - a.time)

export const useUsed = () => useQuery({ queryKey: ["used"], queryFn: gyoza.used, staleTime: 60_000, retry: false })

/** Rename, pin and archive one thread. `trigger` is the button that opens the menu. */
export function ThreadMenu({ chat, trigger }: { chat: Chat; trigger: React.ReactElement }) {
  const queries = useQueryClient()
  const fork = useForkThread()
  const projects = useProjects().data
  const [name, setName] = useState<string>()
  const [forkNote, setForkNote] = useState("")
  const mark = useMutation({
    mutationFn: (change: Parameters<typeof gyoza.markThread>[1]) => gyoza.markThread(chat.id, change),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["projects"] })
      setName(undefined)
    },
  })
  const close = () => {
    setName(undefined)
    mark.reset()
  }
  const startFork = async (own: boolean) => {
    setForkNote("")
    let folder = chat.cwd
    if (own) {
      try {
        folder = (await gyoza.copy(folder, "fork")).path
      } catch (x) {
        setForkNote(String(x).replace(/^Error: /, "") || "Could not make a copy")
        return
      }
    }
    fork(chat, folder)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={trigger} aria-label="Rename, pin, archive or fork">
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuItem onClick={() => { mark.reset(); setName(chatTitle(chat.title)) }}><PencilIcon /> Rename</DropdownMenuItem>
          <DropdownMenuItem onClick={() => mark.mutate({ pinned: !chat.pinned })}>
            {chat.pinned ? <PinOffIcon /> : <PinIcon />} {chat.pinned ? "Unpin" : "Pin to top"}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => mark.mutate({ archived: !chat.archived })}>
            {chat.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />} {chat.archived ? "Bring back" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><FolderInputIcon /> Move to project</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 w-52">
              {projects?.filter((p) => !isLoose(p.path) && !p.chats.some((c) => c.id === chat.id)).map((p) => (
                <DropdownMenuItem key={p.path} onClick={() => mark.mutate({ project: p.path })}>{p.name}</DropdownMenuItem>
              ))}
              {chat.project && <DropdownMenuItem onClick={() => mark.mutate({ project: "" })}>Back to its own folder</DropdownMenuItem>}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onClick={() => void startFork(false)}><GitForkIcon /> Fork</DropdownMenuItem>
          {!isCopy(chat.cwd) && <DropdownMenuItem onClick={() => void startFork(true)}>Fork in a new copy</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {forkNote && <span className="absolute right-8 max-w-40 truncate text-xs text-muted-foreground">{forkNote}</span>}
      <Dialog open={name !== undefined || mark.isError} onOpenChange={(open) => { if (!open) close() }}>
        <DialogContent>
          <form className="contents" onSubmit={(e) => { e.preventDefault(); mark.mutate({ title: name?.trim() }) }}>
            <DialogHeader>
              <DialogTitle>{name === undefined ? "That did not work" : "Rename thread"}</DialogTitle>
              <DialogDescription>
                {mark.isError ? "Gyoza could not save this change. Try again." : "Leave it empty to use the first message."}
              </DialogDescription>
            </DialogHeader>
            {name !== undefined && (
              <>
                <Input autoFocus aria-label="Thread name" value={name} onChange={(e) => setName(e.target.value)} />
                <DialogFooter><Button type="submit" disabled={mark.isPending}>Save</Button></DialogFooter>
              </>
            )}
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ThreadRow({ chat, project }: { chat: Chat; project?: string }) {
  const used = useUsed().data?.chats[chat.id]
  const need = needOf(chat, "")
  useNeeds()
  return (
    <div className="group/row relative flex items-center">
      <Item size="sm" className="flex-nowrap rounded-none max-md:flex-wrap max-md:pr-14" render={<Link to={threadPath(chat)} />}>
        <ItemMedia variant="icon"><ToolLogo tool={chat.tool} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{chatTitle(chat.title)}</ItemTitle></ItemContent>
        <ItemActions className="shrink-0 text-xs text-muted-foreground max-md:basis-full max-md:max-w-full! max-md:justify-start! max-md:pl-6">
          {chat.pinned && <PinIcon className="size-3" aria-label="Pinned" />}
          {used && <span title="Tokens used, and their cost at API prices">{usedText(used)}</span>}
          {project && <span className="max-w-32 truncate">{project}</span>}
          {need && <span className={needClass(need)}>{needWords(need)}</span>}
          {isLive(chat) ? <Spinner /> : <span className="w-7 text-right group-focus-within/row:opacity-0 group-hover/row:opacity-0 group-has-aria-expanded/row:opacity-0 max-md:w-auto max-md:opacity-100! pointer-coarse:opacity-100!">{ago(chat.time)}</span>}
        </ItemActions>
      </Item>
      <ThreadMenu chat={chat}
        trigger={<Button variant="ghost" size="icon-sm" className="absolute right-1.5 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100" />} />
    </div>
  )
}

/** Thread rows. `projects` names each thread's project, when the list spans several. */
export function ThreadList({ chats, projects }: { chats: Chat[]; projects?: Map<string, string> }) {
  return (
    <Rows>
      {chats.map((c) => <ThreadRow key={c.id} chat={c} project={projects?.get(c.id)} />)}
    </Rows>
  )
}
