import { Link } from "react-router"

import { needClass, needWords } from "@/app/attention"
import { agentState } from "@/app/data"
import { AgentMark } from "@/app/marks"
import type { Need } from "@/app/needs-data"
import { STATUS } from "@/app/tickets/ticket"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { RISK_WORDS, riskClass } from "@/lib/risk"

/** One row of the needs list: what it is, in the colour it already uses. */
export function NeedRow({ need }: { need: Need }) {
  if (need.kind === "ticket") {
    const [, Icon, color] = STATUS[need.ticket.status] ?? STATUS.todo
    const why = need.ticket.note?.startsWith("Your check:") ? need.ticket.note.replace("Your check: ", "") : "Finished, waiting for you to merge it or send it back"
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><Icon className={color} /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-1 font-normal">{need.ticket.title}</ItemTitle>
          <ItemDescription className="line-clamp-1">{why}</ItemDescription>
        </ItemContent>
        <ItemActions className="shrink-0 text-xs text-muted-foreground">
          {need.ticket.risk && <span className={riskClass(need.ticket.risk.tier)} title={need.ticket.risk.why.join(", ")}>{RISK_WORDS[need.ticket.risk.tier]} ·</span>}
          {need.ticket.project.split("/").pop()} · Answer
        </ItemActions>
      </Item>
    )
  }
  if (need.kind === "agent") {
    return (
      <Item size="sm" className="flex-nowrap rounded-none" render={<Link to={need.to} />}>
        <ItemMedia variant="icon"><AgentMark name={need.agent.name} busy={!!need.agent.doing} off={!need.agent.doing} /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{need.agent.project ? `Work in ${need.agent.project.split("/").pop()}` : need.agent.name}</ItemTitle></ItemContent>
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
