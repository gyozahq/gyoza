import { Link } from "react-router"

import { RunReviewRow } from "@/app/knowledge/recurring"
import { Rows, Section } from "@/app/page"
import { Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"

export function Privacy() {
  return (
    <>
      <Section title="Stays on this computer">
        <Rows>
          <Row title="Plan logins" about="Claude Code and Codex keep them. Gyoza never reads them." />
          <Row title="Chat files" about="They stay where Claude Code and Codex write them. A chat is copied to your team's repo only when you explicitly share it there." />
          <Row title="Private workspace data" about="Your own tickets, notes, plans, connectors and unshared knowledge and chats stay in Gyoza's folder. Tickets are local by default until you turn on Shared for a project." />
          <Row title="Connector keys" about="Gyoza shows only connector names and whether they work." />
          <Row title="Telemetry" about="Gyoza sends no telemetry." />
        </Rows>
      </Section>
      <Section title="Leaves this computer">
        <Rows>
          <Row title="Your messages" about="Claude Code and Codex send them to their own providers, as they do in a terminal." />
          <Row title="Team repo" about="When you connect a private team repo, everyone who can open it reads the people and teams in your workspace, shared knowledge and chats, shared agent templates, shared tickets and addressed teammate messages. Teammate messaging is off until you turn it on.">
            <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/team" />}>Manage</Button>
          </Row>
          <Row title="Shared tickets" about="Turning on Shared for a project stores its ticket titles, details, status, who has each ticket and who wrote it on that project's git remote. Anyone who can open the project repo can read the shared ticket list; threads, notes and copies stay local." />
          <Row title="Learning" about="If you set up learning with LangSmith, traces of your chats and what Gyoza learns are kept in your LangSmith account." />
          <RunReviewRow />
          <Row title="Cloud agents" about="An agent you connect by link can read your team knowledge and messages, and by default your recent coding threads and open tickets, and it can add tickets. You can turn the coding history off on its page.">
            <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/connections" />}>Manage</Button>
          </Row>
        </Rows>
      </Section>
    </>
  )
}
