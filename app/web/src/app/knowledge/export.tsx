import { useMutation } from "@tanstack/react-query"

import { why } from "@/app/knowledge/data"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"

/** Saves all knowledge and memory as plain files. */
export function Export() {
  const save = useMutation({ mutationFn: gyoza.exportKnowledge })
  const reveal = useMutation({ mutationFn: gyoza.reveal })
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <Button variant="outline" size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
        {save.isPending && <Spinner />} Export everything
      </Button>
      {save.data && <span className="min-w-0 break-all">Saved as plain files to {save.data.path}</span>}
      {save.data && <Button variant="ghost" size="sm" onClick={() => reveal.mutate(save.data.path)}>Open folder</Button>}
      {(save.isError || reveal.isError) && (
        <span className="text-destructive" title={why(save.error ?? reveal.error)}>Could not {save.isError ? "export" : "open the folder"}.</span>
      )}
    </div>
  )
}
