import { countWaiting, useNotNow, useWaiting } from "@/app/knowledge/data"
import { Learned } from "@/app/knowledge/learned"
import { RecurringProblems } from "@/app/knowledge/recurring"
import { WaitingList } from "@/app/knowledge/waiting"
import { LearningOff } from "@/app/learning-setup"
import { Page, Section } from "@/app/page"

/** What Gyoza changed in knowledge and memory, why, and what needs a yes. */
export function LearningPage() {
  const notNow = useNotNow()
  const waiting = useWaiting()
  const count = countWaiting(waiting.data, notNow)
  return (
    <Page title="Learning" about="What Gyoza picked up from your chats, what it changed, and why.">
      <LearningOff />
      {(!!waiting.data?.length || waiting.isError) && <Section title={count ? `Waiting for you · ${count}` : "Waiting for you"}><WaitingList notNow={notNow} /></Section>}
      <RecurringProblems />
      <Section title="What changed"><Learned /></Section>
    </Page>
  )
}
