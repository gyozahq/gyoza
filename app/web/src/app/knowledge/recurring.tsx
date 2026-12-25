import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router"

import { threadPath } from "@/app/data"
import { why } from "@/app/knowledge/data"
import { Loaded, Nothing } from "@/app/knowledge/parts"
import { Rows, Section } from "@/app/page"
import { Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { ago, gyoza, type Recurring } from "@/lib/gyoza"

const useRecurring = () => useQuery({ queryKey: ["recurring"], queryFn: gyoza.recurring })

/** Opens the thread at the quoted message. */
function proofPath({ chat, turn, step, quote }: Recurring["rows"][number]["examples"][number]) {
  if (turn === null) return threadPath({ id: chat })
  return `${threadPath({ id: chat })}?${new URLSearchParams({ turn: String(turn), step: String(step), quote })}`
}

function Problem({ row }: { row: Recurring["rows"][number] }) {
  const queries = useQueryClient()
  const file = useMutation({
    mutationFn: () => gyoza.fileRecurring(row.key, row.project),
    onSuccess: () => Promise.all(["recurring", "tickets"].map((key) => queries.invalidateQueries({ queryKey: [key] }))),
  })
  return (
    <Item size="sm" className="rounded-none">
      <ItemContent className="min-w-0 gap-1.5">
        <ItemTitle className="line-clamp-none w-full break-words">{row.label}</ItemTitle>
        <p className="text-xs text-muted-foreground">{row.runs} {row.runs === 1 ? "run" : "runs"}{row.project && ` · ${row.project.split("/").pop()}`}</p>
        {row.examples.map((e) => (
          <Link key={e.chat} to={proofPath(e)} className="truncate text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            {ago(e.at)} · {e.ticket || e.title}{e.quote && `: “${e.quote}”`}
          </Link>
        ))}
        {file.isError && <p className="text-xs text-destructive">{why(file.error)}</p>}
      </ItemContent>
      {row.project && (
        <ItemActions>
          {row.filed
            ? <span className="text-xs text-muted-foreground">{row.filed}</span>
            : <Button variant="outline" size="sm" disabled={file.isPending} onClick={() => file.mutate()}>{file.isPending && <Spinner />} File a ticket</Button>}
        </ItemActions>
      )}
    </Item>
  )
}

export function RecurringProblems() {
  const found = useRecurring()
  const data = found.data
  const off = data && (!data.key
    ? "Add OPENROUTER_API_KEY under [env] in kf.toml to have finished runs reviewed."
    : !data.on ? "Run review is off. Turn it on in Settings, under Privacy." : "")
  return (
    <Section title="What keeps going wrong">
      <Loaded view={found} what="what keeps going wrong">
        {data && (data.rows.length
          ? <Rows>{data.rows.map((row) => <Problem key={`${row.project}/${row.key}`} row={row} />)}</Rows>
          : <Nothing title="Nothing yet" about={off || `Problems raven-1 sees in finished runs show up here, counted over ${data.days} days.`} />)}
      </Loaded>
    </Section>
  )
}

/** The switch in Settings, saying what is sent and where. */
export function RunReviewRow() {
  const queries = useQueryClient()
  const found = useRecurring()
  const set = useMutation({
    mutationFn: gyoza.setRecurring,
    onSuccess: (data) => queries.setQueryData(["recurring"], data),
  })
  const data = found.data
  return (
    <Row title="Run review" about={"When this is on, each finished ticket or thread run is sent to OpenRouter, where raven-1 reads it for problems. "
      + "Keys, tokens and email addresses that Gyoza recognises are removed first."
      + (data && !data.key ? " Nothing is sent now: there is no OPENROUTER_API_KEY." : "")}>
      <Switch aria-label="Run review" checked={!!data?.on} disabled={!data || set.isPending} onCheckedChange={(on) => set.mutate(on)} />
    </Row>
  )
}
