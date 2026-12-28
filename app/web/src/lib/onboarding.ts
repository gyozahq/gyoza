// The first-run path and which advanced surfaces the person has turned on. Kept in this browser's storage.
import type { DeviceList, Level, Places, Plan, Project, StartState, Vault, Workspace } from "./gyoza.ts"

export const ADVANCED = [
  ["knowledge", "Knowledge and memory", "What agents know: skills, rules and memory, at each level."],
  ["learning", "Learning", "Turns your corrections into memory and skills, tested before they go live."],
  ["team", "Team", "Share knowledge, chosen chats and tickets with your team."],
  ["host", "Devices and host", "Use Gyoza from your phone, another computer or an always-on host."],
  ["vault", "Vault", "Keys and secrets your agents can use."],
] as const
export type Surface = typeof ADVANCED[number][0]

export const STARTER = "Read this project and tell me in a few lines what it does, how to run it and its tests, and one small improvement worth making first. Do not change any files."
export const STARTER_TITLE = "Explain this project"

/** What the install or this browser has already seen. The engine's state wins when both know. */
export const mergeStart = (server: StartState | undefined, viewed: boolean, skippedHere: boolean): StartState => ({
  seen: !!server?.seen || viewed,
  skipped: !!server?.skipped || skippedHere,
})

export type Steps = { agent: boolean; project: boolean; task: boolean; seen: boolean }
export type Facts = { plans?: Plan[]; projects?: Project[]; seen: boolean; loose: (path: string) => boolean }

const ready = (p: Plan) => p.signed_in || p.models.some((m) => m.id.includes("/"))

/** Which of the four first-run steps are done, read from what is already on this machine. */
export function steps({ plans = [], projects = [], seen, loose }: Facts): Steps {
  const own = projects.filter((p) => !loose(p.path))
  return {
    agent: plans.some(ready),
    project: own.length > 0,
    task: projects.some((p) => p.chats.length > 0),
    seen,
  }
}

export const doneCount = (s: Steps) => Object.values(s).filter(Boolean).length

/** The first-run page shows on its own until every step is done or the person skips it. */
export const firstRun = (s: Steps, skipped: boolean) => !skipped && !(s.agent && s.task)

type Store = Pick<Storage, "getItem" | "setItem">
const store = (): Store | undefined => (globalThis as { localStorage?: Store }).localStorage
const listeners = new Set<() => void>()

/** What is already set up on this machine. */
export type Setup = { levels?: Level[]; learning?: { on: boolean }; workspace?: Workspace; places?: Places; devices?: DeviceList; vault?: Vault }

const remembers = (l: Level) => l.files.length > 0 || l.memory.facts.length > 0 || l.memory.episodes.length > 0 || l.memory.notes.length > 0
  || !!l.memory.profile.preferences?.length || !!l.memory.profile.context?.length

/** The advanced pages that already hold data or settings, so they stay where the person left them. */
export function inUse({ levels, learning, workspace, places, devices, vault }: Setup): Surface[] {
  const used: Record<Surface, boolean> = {
    knowledge: !!levels?.some(remembers),
    learning: !!learning?.on,
    team: !!places?.teams.length || !!workspace?.space || (workspace?.members.length ?? 0) > 1,
    host: !!devices?.on || !!devices?.devices.length,
    vault: !!vault?.names.length,
  }
  return ADVANCED.map(([k]) => k).filter((k) => used[k])
}

/** Shown in its usual place when turned on, or when in use and not turned off. */
export const shown = (used: Surface[], s = store()) =>
  ADVANCED.map(([k]) => k).filter((k) => s?.getItem(`more:${k}`) === "on" || (used.includes(k) && s?.getItem(`more:${k}`) !== "off"))

export function turn(surface: Surface, on: boolean, s = store()) {
  s?.setItem(`more:${surface}`, on ? "on" : "off")
  listeners.forEach((l) => l())
}

export const skipped = (s = store()) => s?.getItem("start:skipped") === "1"
export const seen = (s = store()) => s?.getItem("start:seen") === "1"
export function mark(key: "skipped" | "seen", s = store()) {
  s?.setItem(`start:${key}`, "1")
  listeners.forEach((l) => l())
}

/** For useSyncExternalStore: changes here, and in another window of the app. */
export function watch(changed: () => void) {
  listeners.add(changed)
  addEventListener("storage", changed)
  return () => { listeners.delete(changed); removeEventListener("storage", changed) }
}
