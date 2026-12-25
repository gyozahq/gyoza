import { byKind, loadLine, whereName, type TreeFile } from "@/app/knowledge/data"
import { cn } from "@/lib/utils"

/** Files grouped by what they are: goals, domains, skills. The open file is marked. */
export function Tree({ files, open, places, onOpen }: { files: TreeFile[]; open?: TreeFile; places: boolean; onOpen: (file: TreeFile) => void }) {
  const mixed = files.some((f) => f.status !== "untested") // marking every file says nothing
  return (
    <nav className="flex flex-col gap-5" aria-label="Knowledge files">
      {byKind(files).map((g) => (
        <div key={g.kind} className="flex flex-col gap-1">
          <p className="flex justify-between px-3 text-xs font-medium text-muted-foreground">{g.kind} <span className="font-normal tabular-nums">{g.files.length}</span></p>
          <ul className="flex flex-col gap-0.5">
            {g.files.map((f) => (
              <li key={f.key}>
                <button type="button" aria-current={open?.key === f.key || undefined} onClick={() => onOpen(f)}
                  className={cn("relative flex w-full flex-col rounded-xl px-3 py-2 text-left transition-colors hover:bg-muted",
                    open?.key === f.key && "bg-muted before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-full before:bg-yuzu")}>
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <span className="min-w-0 truncate">{f.name}</span>
                    {mixed && f.status === "untested" && <span className="size-1.5 shrink-0 rounded-full bg-wait" role="img" aria-label="Still being tried" title="Still being tried" />}
                    {places && <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{whereName(f.scope)}</span>}
                  </span>
                  {f.about && <span className="truncate text-xs text-muted-foreground">{f.about}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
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
