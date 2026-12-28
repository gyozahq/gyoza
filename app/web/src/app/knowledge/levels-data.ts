import { useQuery } from "@tanstack/react-query"
import { BotIcon, Building2Icon, FolderIcon, UserIcon, UsersIcon } from "lucide-react"

import { gyoza } from "@/lib/gyoza"

export const LEVELS = [
  { id: "org", name: "Organization", about: "All your people and their agents", empty: "Share a skill or domain here and everyone's agents follow it.", Icon: Building2Icon },
  { id: "team", name: "Teams", about: "People you work with, and their agents", empty: "Make a team, then share a skill or domain with it.", Icon: UsersIcon },
  { id: "project", name: "Projects", about: "Anyone working in that folder", empty: "Gyoza adds to a project as people work in it.", Icon: FolderIcon },
  { id: "person", name: "You", about: "All your agents, in every project", empty: "Chat as usual and Gyoza fills this in.", Icon: UserIcon },
  { id: "agent", name: "One agent", about: "Only Claude Code, or only Codex", empty: "Things only one of your agents needs to know go here.", Icon: BotIcon },
] as const
export type LevelId = (typeof LEVELS)[number]["id"]
export const levelOf = (scope: string) => scope.split(":")[0] as LevelId

export const usePlaces = () => useQuery({ queryKey: ["places"], queryFn: gyoza.places, staleTime: 60_000 })
