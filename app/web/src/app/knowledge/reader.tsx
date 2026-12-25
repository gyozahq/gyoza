import { useState } from "react"
import { Streamdown } from "streamdown"

import { whereName, type Entry } from "@/app/knowledge/data"
import { From, Remove, Wrong } from "@/app/knowledge/parts"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"

/** One item in full, in a panel beside the list. */
export function Reader({ entry, onClose }: { entry?: Entry; onClose: () => void }) {
  const [copied, setCopied] = useState("")
  return (
    <Sheet open={!!entry} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full! gap-0 sm:max-w-xl!">
        {entry && (
          <>
            <SheetHeader className="border-b pr-12">
              <SheetTitle className="line-clamp-3">{entry.title}</SheetTitle>
              <SheetDescription>
                {entry.kind} · {whereName(entry.scope)}{entry.path && ` · ${entry.trying ? "Still being tried" : "In use"}`}
              </SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
              {entry.text ? <Streamdown className="text-sm leading-relaxed">{entry.text}</Streamdown>
                : <p className="text-muted-foreground">There is nothing written here yet.</p>}
              {!!entry.evidence?.length && (
                <p className="mt-6 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  From {entry.evidence.map((e) => <From key={e} chat={e} />)}
                </p>
              )}
            </div>
            <SheetFooter key={entry.key} className="flex-row flex-wrap items-center border-t">
              <Button variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(entry.text).then(() => setCopied(entry.key))}>
                {copied === entry.key ? "Copied" : "Copy"}
              </Button>
              {entry.trying && entry.path && <Remove scope={entry.scope} path={entry.path} title={entry.title} onDone={onClose} />}
              <Wrong about={entry.title} where={whereName(entry.scope)} />
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
