import { loadLine, type TreeFile, type TreeGroup } from "@/app/knowledge/data"
import { cn } from "@/lib/utils"

/** Files grouped by where they apply. The open file is marked. */
export function Tree({ groups, open, onOpen }: { groups: TreeGroup[]; open?: TreeFile; onOpen: (file: TreeFile) => void }) {
  return (
    <nav className="flex flex-col gap-4" aria-label="Knowledge files">
      {groups.map((g) => (
        <div key={g.id} className="flex flex-col gap-1">
          <p className="px-2 text-xs font-medium text-muted-foreground">{g.title}</p>
          <ul className="flex flex-col">
            {g.files.map((f) => {
              const on = open?.key === f.key
              return (
                <li key={f.key}>
                  <button type="button" onClick={() => onOpen(f)}
                    className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted",
                      on && "bg-muted font-medium")}>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.path}</span>
                    {f.status === "untested" && <span className="size-1.5 shrink-0 rounded-full bg-wait" role="img" aria-label="Still being tried" title="Still being tried" />}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </nav>
  )
}

export function FileMeta({ file }: { file: TreeFile }) {
  return (
    <p className="text-xs text-muted-foreground">
      {file.memory ? "Memory" : file.status === "untested" ? "Still being tried" : "In use"}
      {` · ${file.lines} ${file.lines === 1 ? "line" : "lines"}`}
      {file.loads && ` · ${loadLine(file.loads)}`}
    </p>
  )
}
