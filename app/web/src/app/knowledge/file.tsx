import { useState } from "react"
import { Streamdown } from "streamdown"

import { splitHead, type TreeFile } from "@/app/knowledge/data"
import { ShareFile } from "@/app/knowledge/levels"
import { FileMeta } from "@/app/knowledge/tree"
import { From, Remove } from "@/app/knowledge/parts"
import { Switch } from "@/components/ui/switch"

/** One Markdown or skill file: rendered, or the raw source. */
export function FileView({ file }: { file: TreeFile }) {
  const [raw, setRaw] = useState(false)
  const skill = file.path.endsWith("SKILL.md") || file.path.startsWith("skills/")
  const { fields, body } = splitHead(file.content)
  const shown = (skill && fields ? body : file.content).replace(/^\s*# .*\n/, "") // the page already has the title
  const markdown = file.path.endsWith(".md")
  return (
    <article className="flex min-h-0 flex-1 flex-col gap-4">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold tracking-tight">{file.name}</h2>
            <p className="mt-1 font-mono text-xs break-all text-muted-foreground">{file.path}</p>
          </div>
          <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Raw source
            <Switch size="sm" aria-label="Show raw source" checked={raw} onCheckedChange={setRaw} />
          </label>
          <ShareFile file={file} />
          </div>
        </div>
        <FileMeta file={file} />
        {!!file.chats.length && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            Learned from {file.chats.slice(0, 6).map((c) => <From key={c} chat={c} />)}
            {file.chats.length > 6 && <span>and {file.chats.length - 6} more</span>}
          </p>
        )}
      </header>
      {file.kind === "Skills" && !raw && file.about && <p className="rounded-xl bg-muted px-4 py-3 text-sm leading-relaxed">{file.about}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {raw || !markdown
          ? <pre className="font-mono text-xs leading-5 whitespace-pre-wrap">{file.content || "This file is empty."}</pre>
          : body.trim()
            ? <Streamdown className="text-[0.9375rem] leading-relaxed">{shown}</Streamdown>
            : <p className="text-sm text-muted-foreground">There is nothing written here yet.</p>}
      </div>
      {file.status === "untested" && <Remove scope={file.scope} path={file.path} title={file.path} />}
    </article>
  )
}
