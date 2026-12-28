import { Link } from "react-router"

import { projectPath } from "@/app/data"

export function PageHeader({ folder, title }: { folder?: string; title?: string }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 px-5 text-sm max-md:pl-12" data-tauri-drag-region>
      {folder && <Link to={projectPath(folder)} className="shrink-0 text-muted-foreground hover:text-foreground">{folder.split("/").pop()}</Link>}
      {folder && title && <span className="text-muted-foreground/50">/</span>}
      <span className="truncate font-medium">{title}</span>
    </header>
  )
}
