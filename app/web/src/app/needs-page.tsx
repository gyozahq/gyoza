import { useSearchParams } from "react-router"

import { NeedRow } from "@/app/needs"
import { useNeeds } from "@/app/needs-data"
import { Page, Rows } from "@/app/page"
import { PromptCard } from "@/app/prompts"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

/** One place with everything waiting for the person; each row opens the thing. A notification's request shows first. */
export function NeedsPage() {
  const needs = useNeeds()
  const [params] = useSearchParams()
  const prompt = params.get("prompt")
  return (
    <Page title="Needs you" about="Everything waiting for you. Each row opens the thing that needs you.">
      {prompt && <PromptCard token={prompt} />}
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
