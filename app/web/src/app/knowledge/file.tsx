import { useState } from "react"
import { Streamdown } from "streamdown"

import { splitHead, whereName, type TreeFile } from "@/app/knowledge/data"
import { FileMeta } from "@/app/knowledge/tree"
import { Remove } from "@/app/knowledge/parts"
import { Switch } from "@/components/ui/switch"

/** One Markdown or skill file: rendered, or the raw source. */
export function FileView({ file }: { file: TreeFile }) {
  const [raw, setRaw] = useState(false)
  const skill = file.path.endsWith("SKILL.md") || file.path.startsWith("skills/")
  const { fields, body } = splitHead(file.content)
  const markdown = file.path.endsWith(".md")
  return (
    <article className="flex min-h-0 flex-1 flex-col gap-4">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate font-mono text-sm">{file.path}</h2>
            <p className="text-xs text-muted-foreground">{whereName(file.scope)}</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Raw source
            <Switch size="sm" aria-label="Show raw source" checked={raw} onCheckedChange={setRaw} />
          </label>
        </div>
        <FileMeta file={file} />
      </header>
      {skill && fields && !raw && (fields.name || fields.description) && (
        <dl className="grid gap-2 rounded-xl border bg-card px-3 py-2 text-sm">
          {fields.name && <div><dt className="text-xs text-muted-foreground">Name</dt><dd>{fields.name}</dd></div>}
          {fields.description && <div><dt className="text-xs text-muted-foreground">Description</dt><dd>{fields.description}</dd></div>}
        </dl>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {raw || !markdown
          ? <pre className="font-mono text-xs leading-5 whitespace-pre-wrap">{file.content || "This file is empty."}</pre>
          : body.trim()
            ? <Streamdown className="text-sm leading-relaxed">{skill && fields ? body : file.content}</Streamdown>
            : <p className="text-sm text-muted-foreground">There is nothing written here yet.</p>}
      </div>
      {file.status === "untested" && <Remove scope={file.scope} path={file.path} title={file.path} />}
    </article>
  )
}
