import { Link } from "react-router"

import { RunReviewRow } from "@/app/knowledge/recurring"
import { Rows, Section } from "@/app/page"
import { Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"

export function Privacy() {
  return (
    <>
      <Section title="Stays on this Mac">
        <Rows>
          <Row title="Plan logins" about="Claude Code and Codex keep them. Gyoza never reads them." />
          <Row title="Chat files" about="They stay where Claude Code and Codex write them." />
          <Row title="Workspace and tickets" about="Kept in Gyoza's folder. Nothing is synced to teammates." />
          <Row title="Connector keys" about="Gyoza shows only connector names and whether they work." />
        </Rows>
      </Section>
      <Section title="Leaves this Mac">
        <Rows>
          <Row title="Your messages" about="Claude Code and Codex send them to their own providers, as they do in a terminal." />
          <Row title="Learning" about="If you set up learning with LangSmith, traces of your chats and what Gyoza learns are kept in your LangSmith account." />
          <RunReviewRow />
          <Row title="Cloud agents" about="An agent you connect by link can read your team knowledge and messages.">
            <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/connections" />}>Manage</Button>
          </Row>
        </Rows>
      </Section>
    </>
  )
}
