import { NeedRow } from "@/app/needs"
import { useNeeds } from "@/app/needs-data"
import { Page, Rows } from "@/app/page"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

/** One place with everything waiting for the person; each row opens the thing. */
export function NeedsPage() {
  const needs = useNeeds()
  return (
    <Page title="Needs you" about="Everything waiting for you. Each row opens the thing that needs you.">
      {needs.length ? <Rows>{needs.map((n) => <NeedRow key={n.key} need={n} />)}</Rows> : (
        <Empty className="border">
          <EmptyHeader><EmptyTitle>Nothing needs you</EmptyTitle>
            <EmptyDescription>Threads, tickets and agents that wait for you will appear here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Page>
  )
}
