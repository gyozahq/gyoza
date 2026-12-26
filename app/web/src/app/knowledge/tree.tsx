import { ChevronRightIcon, FileTextIcon, FolderIcon } from "lucide-react"

import { inFolders, loadLine, whereName, type Folder, type TreeFile } from "@/app/knowledge/data"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

type Shared = { open?: TreeFile; places: boolean; mixed: boolean; onOpen: (file: TreeFile) => void }

function Inside({ folder, open, places, mixed, onOpen }: { folder: Folder } & Shared) {
  const shared = { open, places, mixed, onOpen }
  return (
    <ul className="flex flex-col gap-0.5">
      {folder.folders.map((f) => (
        <li key={f.name}>
          <Collapsible defaultOpen>
            <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-sm font-medium hover:bg-muted">
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 break-all">{f.name}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="ml-3.5 border-l pl-2">
              <Inside folder={f} {...shared} />
            </CollapsibleContent>
          </Collapsible>
        </li>
      ))}
      {folder.files.map((f) => (
        <li key={f.key}>
          <button type="button" aria-current={open?.key === f.key || undefined} onClick={() => onOpen(f)}
            className={cn("relative flex w-full items-start gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-muted",
              open?.key === f.key && "bg-muted before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-yuzu")}>
            <FileTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm break-all">{f.path.split("/").pop()}</span>
              {f.about && <span className="block truncate text-xs text-muted-foreground">{f.about}</span>}
            </span>
            {mixed && f.status === "untested" && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-wait" role="img" aria-label="Still being tried" title="Still being tried" />}
            {places && <span className="shrink-0 text-xs text-muted-foreground">{whereName(f.scope)}</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Files in their folders. The open file is marked. */
export function Tree({ files, open, places, onOpen }: { files: TreeFile[]; open?: TreeFile; places: boolean; onOpen: (file: TreeFile) => void }) {
  const mixed = files.some((f) => f.status !== "untested") // marking every file says nothing
  return (
    <nav aria-label="Knowledge files">
      <Inside folder={inFolders(files)} open={open} places={places} mixed={mixed} onOpen={onOpen} />
    </nav>
  )
}

export function FileMeta({ file }: { file: TreeFile }) {
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      {`${whereName(file.scope)} · ${file.status === "untested" ? "Still being tried" : "In use"} · ${file.lines} ${file.lines === 1 ? "line" : "lines"}`}
      {file.loads && ` · ${loadLine(file.loads)}`}
    </p>
  )
}
