import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronRight } from "lucide-react"
import { useState } from "react"

import { Rows, Section } from "@/app/page"
import { Failed, Loading, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { type Copy, gyoza } from "@/lib/gyoza"

const size = (bytes: number) => `${(bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`

function CopyRow({ copy, onWarning }: { copy: Copy; onWarning: (text: string) => void }) {
  const queries = useQueryClient()
  // What would be lost, and the code that confirms removing exactly that.
  const [asked, setAsked] = useState<{ text: string; code: string }>()
  const remove = useMutation({
    mutationFn: () => gyoza.removeCopy(copy.path, asked?.code),
    onSuccess: ({ warning }) => {
      onWarning(warning ?? "")
      return queries.invalidateQueries({ queryKey: ["copies"] })
    },
    onError: (e) => {
      const loss = String(e).match(/(Removing this copy would discard: .*) \[confirm (\w+)\]/)
      if (loss) setAsked({ text: loss[1], code: loss[2] })
      else return queries.invalidateQueries({ queryKey: ["copies"] })
    },
  })
  if (copy.error !== undefined) return <Row title={copy.path} about={copy.error} />

  const details = [...copy.files, ...copy.commits]
  const state = [
    copy.running && "Run in progress",
    copy.files.length && `${copy.files.length} uncommitted`,
    copy.commits.length && `${copy.commits.length} unmerged commits`,
  ].filter(Boolean).join(" · ") || "Clean"
  const owner = [...copy.tickets, ...copy.threads].join(" · ") || "No linked thread"

  return (
    <Row
      title={copy.branch || "Detached HEAD"}
      about={
        <>
          <span className="block">{owner}</span>
          <span className="block break-all">{copy.path} · {size(copy.size)}</span>
          {details.length ? (
            <Collapsible>
              <CollapsibleTrigger className="flex items-center gap-1 [&[data-panel-open]>svg]:rotate-90">
                <ChevronRight className="size-3.5 transition-transform" />{state}
              </CollapsibleTrigger>
              <CollapsibleContent className="pl-4.5 font-mono text-xs break-all">
                {details.map((line) => <span key={line} className="block">{line}</span>)}
              </CollapsibleContent>
            </Collapsible>
          ) : <span className="block">{state}</span>}
          {asked && <span role="alert" className="block break-all text-destructive">{asked.text}</span>}
          {remove.isError && !String(remove.error).includes("would discard") && (
            <span role="alert" className="block text-destructive">{String(remove.error)}</span>
          )}
        </>
      }
    >
      <Button variant={asked ? "destructive" : "ghost"} size="sm" disabled={copy.running || remove.isPending} onClick={() => remove.mutate()}>
        {asked ? "Discard and remove" : "Remove"}
      </Button>
      {asked && <Button variant="outline" size="sm" onClick={() => { setAsked(undefined); remove.reset() }}>Cancel</Button>}
    </Row>
  )
}

export function Copies() {
  const copies = useQuery({ queryKey: ["copies"], queryFn: gyoza.copies })
  const [warning, setWarning] = useState("")

  if (copies.isPending) return <Loading />
  if (!copies.data) return <Failed text="Could not load copies." retry={() => copies.refetch()} />

  return (
    <Section title="Copies made for tickets and threads on this Mac">
      {warning && <Failed text={warning} />}
      <Rows>
        {copies.data.map((c) => <CopyRow key={c.path} copy={c} onWarning={setWarning} />)}
        {!copies.data.length && <Row title="No copies" />}
      </Rows>
    </Section>
  )
}
