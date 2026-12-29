import { Link } from "react-router"

import { needClass, needWords } from "@/app/attention"
import { reason, toolName } from "@/app/agents/words"
import { agentState } from "@/app/data"
import { AgentMark } from "@/app/marks"
import type { Need } from "@/app/needs-data"
import { RiskLine } from "@/app/risk"
import { STATUS } from "@/app/tickets/ticket"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"

/** One row of the needs list: what it is, in the colour it already uses. */
export function NeedRow({ need }: { need: Need }) {
  if (need.kind === "ticket") {
    const [, Icon, color] = STATUS[need.ticket.status] ?? STATUS.todo
    const why = need.ticket.note?.startsWith("Your check:") ? need.ticket.note.replace("Your check: ", "") : "Finished, waiting for you to merge it or send it back"
    const next = need.ticket.note?.startsWith("Your check: Budget reached:") ? "Raise budget" : need.ticket.status === "review" ? "Review" : "Answer"
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 font-normal">{need.ticket.title}</ItemTitle>
          <ItemDescription className="line-clamp-2">{why}</ItemDescription>
          <RiskLine risk={need.ticket.risk} />
        </ItemContent>
        <ItemActions className="shrink-0 text-xs text-muted-foreground">
          {need.ticket.project.split("/").pop()} · {next}
        </ItemActions>
      </Item>
    )
  }
  if (need.kind === "agent") {
    const failed = !!need.agent.error && !need.agent.error.startsWith("Your check:") && !need.agent.doing
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><AgentMark name={need.agent.name} busy={!!need.agent.doing} off={!need.agent.doing} /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-1 font-normal">{need.agent.name}</ItemTitle>
          {(need.agent.project || failed) && <ItemDescription className="line-clamp-2">{[need.agent.project && `Agent in ${need.agent.project.split("/").pop()}`, failed && `${reason(need.agent.error, toolName(need.agent)).replace(/^./, (c) => c.toUpperCase())}`].filter(Boolean).join(" · ")}</ItemDescription>}
        </ItemContent>
        <ItemActions className="max-w-72 text-xs text-muted-foreground"><span className="truncate">{agentState(need.agent).text}</span></ItemActions>
      </Item>
    )
  }
  if (need.kind === "thread") {
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><span className={`size-2 rounded-full ${need.need === "failed" ? "bg-destructive" : "bg-wait"}`} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{need.title}</ItemTitle></ItemContent>
        <ItemActions className={`shrink-0 text-xs ${needClass(need.need)}`}>{needWords(need.need)}</ItemActions>
      </Item>
    )
  }
  return (
    <Item size="sm" className="rounded-none" render={<Link to={need.to} />}>
      <ItemMedia variant="icon"><span className="size-2 rounded-full bg-wait" /></ItemMedia>
      <ItemContent><ItemTitle className="font-normal">{need.title}</ItemTitle></ItemContent>
    </Item>
  )
}
