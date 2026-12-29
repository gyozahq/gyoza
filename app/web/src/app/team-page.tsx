import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BookOpenIcon, UserIcon, UsersIcon } from "lucide-react"
import { useState } from "react"
import { Link, useParams } from "react-router"

import { SharedChats } from "@/app/access"
import { filesIn, teamName, useLevels } from "@/app/knowledge/data"
import { NewTeam } from "@/app/knowledge/levels"
import { usePlaces } from "@/app/knowledge/levels-data"
import { Page, Rows, Section } from "@/app/page"
import { Confirm } from "@/app/settings/parts"
import { TeamMessages } from "@/app/team-messages"
import { Tickets } from "@/app/tickets/tickets"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { gyoza } from "@/lib/gyoza"

const Line = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>

function Row({ Icon, name, note, to, action }: { Icon: typeof UserIcon; name: string; note?: string; to?: string; action?: React.ReactNode }) {
  return (
    <Item size="sm" className="rounded-none" render={to ? <Link to={to} /> : undefined}>
      <ItemMedia variant="icon"><Icon /></ItemMedia>
      <ItemContent className="min-w-0"><ItemTitle className="line-clamp-1 font-normal">{name}</ItemTitle></ItemContent>
      {(note || action) && <ItemActions className="gap-2 text-xs text-muted-foreground">{note}{action}</ItemActions>}
    </Item>
  )
}

function RemovePerson({ team, person }: { team: string; person: string }) {
  const queries = useQueryClient()
  const remove = useMutation({
    mutationFn: () => gyoza.removeFromTeam(person, team),
    onSettled: async () => {
      await Promise.all(["team-people", "places", "knowledge", "shared"].map((key) => queries.invalidateQueries({ queryKey: [key] })))
    },
  })
  if (remove.isPending) return <span role="status">Removing…</span>
  const label = `Remove ${person} from ${teamName(team)}`
  return (
    <>
      {remove.isError && <span role="alert" className="text-destructive">Not removed.</span>}
      <Confirm label="Remove" ariaLabel={label} title={`${label}?`}
        about="This changes only this team's membership. It does not revoke repo access or delete anything already shared." onYes={() => remove.mutate()} />
    </>
  )
}

/** Puts a person in a team, next to the teams they are already in. */
function AddPerson({ team, people, members }: { team: string; people: { name: string; teams: string[] }[]; members: { name: string; person?: string }[] }) {
  const queries = useQueryClient()
  const [name, setName] = useState("")
  const add = useMutation({
    mutationFn: () => {
      const typed = name.trim()
      const who = members.find((m) => m.name.toLowerCase() === typed.toLowerCase())?.person || typed
      const known = people.find((p) => p.name.toLowerCase() === who.toLowerCase())
      return gyoza.setTeams(known?.name ?? who, [...new Set([...known?.teams ?? [], team])])
    },
    onSuccess: async () => {
      setName("")
      await Promise.all(["team-people", "places"].map((key) => queries.invalidateQueries({ queryKey: [key] })))
    },
  })
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate() }}>
      <Input aria-label="Email or name" placeholder="Email or name" className="w-64" value={name} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" size="sm" variant="outline" disabled={!name.trim() || add.isPending}>Add</Button>
      {add.isError && <span className="text-sm text-destructive">Not added. Use an email, or a name without spaces.</span>}
    </form>
  )
}

/** The organization, or one team in it: its people, what they know, and the chats they share. */
export function TeamPage() {
  const { id = "org" } = useParams()
  const org = id === "org"
  const scope = org ? "org" : `team:${id}`
  const places = usePlaces().data
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: gyoza.workspace, staleTime: 60_000 }).data
  const people = useQuery({ queryKey: ["team-people"], queryFn: gyoza.teamPeople }).data ?? []
  const levels = useLevels()
  const [naming, setNaming] = useState(false)
  const files = filesIn(levels.data ?? []).filter((f) => f.scope === scope)
  const members = org ? workspace?.members ?? []
    : people.filter((p) => p.teams.includes(id)).map((p) => ({ name: p.name, you: p.name === places?.person }))

  return (
    <Page wide={org} title={org ? workspace?.name ?? "Organization" : teamName(id)}
      about={org ? "Everyone here, and what every agent can use." : "The people in this team, and what their agents can use."}>
      {org && <Section title="Tickets in every project"><Tickets folder="" /></Section>}
      {org && (
        <Section title="Teams" action={places?.person && <Button size="sm" variant="outline" onClick={() => setNaming(true)}>New team</Button>}>
          {places?.teams.length ? <Rows>{places.teams.map((t) => <Row key={t} Icon={UsersIcon} name={teamName(t)} to={`/team/${t}`} />)}</Rows> : <Line>No teams yet.</Line>}
        </Section>
      )}
      <Section title="People" action={org && <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/team" />}>Manage</Button>}>
        {!!members.length && <Rows>{members.map((m) => <Row key={m.name} Icon={UserIcon}
          name={m.you ? workspace?.me.name ?? m.name : m.name} note={m.you ? "You" : undefined}
          action={!org && places?.teams.includes(id) && <RemovePerson team={id} person={m.name} />} />)}</Rows>}
        {!org && <AddPerson team={id} people={people} members={workspace?.members ?? []} />}
      </Section>
      <Section title="Knowledge">
        {files.length ? <Rows>{files.map((f) => <Row key={f.key} Icon={BookOpenIcon} name={f.name} note={f.kind} to={`/knowledge?scope=${encodeURIComponent(f.scope)}&path=${encodeURIComponent(f.path)}`} />)}</Rows>
          : <Line>{levels.isPending ? "Loading…" : "Nothing yet. Open one of your skills in Knowledge and press Share."}</Line>}
      </Section>
      <Section title="Chats"><SharedChats to={scope} /></Section>
      {org && <Section title="Teammate agents"><TeamMessages /></Section>}
      <NewTeam open={naming} onOpenChange={setNaming} />
    </Page>
  )
}
