import { ChevronDownIcon, FolderIcon } from "lucide-react"
import { useState } from "react"
import { useNavigate } from "react-router"

import { Composer } from "@/app/composer"
import { recent, useProjects } from "@/app/data"
import { ThreadList } from "@/app/thread-list"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"

export function HomePage() {
  const projects = useProjects()
  const navigate = useNavigate()
  const [picked, setPicked] = useState("")
  const project = projects.data?.find((p) => p.path === picked) ?? projects.data?.[0]

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6" data-tauri-drag-region>
      <div className="mx-auto mt-[18vh] flex w-full max-w-2xl flex-col gap-5 pb-10">
        <h1 className="text-2xl font-semibold tracking-tight">What should we work on?</h1>
        <Composer placeholder="Ask, or describe what you want done"
          onSend={(m) => project && navigate(`/thread/${encodeURIComponent(`new:${crypto.randomUUID()}`)}`, { state: { ...m, folder: project.path } })}>
          <DropdownMenu>
            <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" />}>
              <FolderIcon /> {project?.name ?? "Project"} <ChevronDownIcon className="opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuRadioGroup value={project?.path} onValueChange={setPicked}>
                {projects.data?.map((p) => <DropdownMenuRadioItem closeOnClick key={p.path} value={p.path}><FolderIcon /> {p.name}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </Composer>
        <section className="mt-6 flex flex-col gap-2.5">
          <h2 className="text-sm font-medium text-muted-foreground">Pick up where you left off</h2>
          <ThreadList chats={recent(projects.data).slice(0, 5)} />
        </section>
      </div>
    </div>
  )
}
