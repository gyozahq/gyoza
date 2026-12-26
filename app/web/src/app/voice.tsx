import { useQueryClient } from "@tanstack/react-query"
import { MicIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { binding, format, useEscape, useShortcut } from "@/app/shortcuts"
import { draftOf, update, useThreadState } from "@/app/thread-store"
import { InputGroupButton } from "@/components/ui/input-group"
import { desktop, gyoza } from "@/lib/gyoza"

const TOOLS = ["Gyoza", "Claude Code", "Codex", "Grok", "GitHub", "Tauri", "shadcn", "Tailwind", "README", "pytest"]

/** Names the recognizer should expect: tools, then the folder's files. Apple asks for at most 100. */
export function expected(paths: string[]) {
  const names = paths.map((p) => p.split("/").pop()!).filter((n) => !n.startsWith("."))
  return [...new Set([...TOOLS, ...names])].slice(0, 100)
}

/** The microphone in a message box: words are added to the draft as they are heard. Nothing is sent. */
export function VoiceButton({ box, folder, active }: { box: string; folder: string; active: boolean }) {
  const queries = useQueryClient()
  const [on, setOn] = useState(false)
  const [problem, setProblem] = useState("")
  // The listening this button started; `written` is the draft as it left it, once the microphone is asked for.
  const turn = useRef<{ written?: string } | null>(null)
  const draft = useThreadState(box).draft

  const stop = () => void gyoza.stopListening()
  const end = () => { turn.current = null; setOn(false) }
  const start = async () => {
    const mine: { written?: string } = (turn.current = {})
    setOn(true)
    setProblem("")
    const listing = folder
      ? await queries.fetchQuery({ queryKey: ["files", folder], queryFn: () => gyoza.files(folder), staleTime: 5000 }).catch(() => null)
      : null
    if (turn.current !== mine) return
    const before = draftOf(box)
    const gap = before && !/\s$/.test(before) ? " " : ""
    mine.written = before
    await gyoza.listen(expected(listing?.items.filter((i) => !i.dir).map((i) => i.path) ?? []), (e) => {
      if (turn.current !== mine) return
      if (e.t === "end") return end()
      if (e.t === "problem") return setProblem(e.text)
      if (draftOf(box) !== mine.written) return
      mine.written = `${before}${gap}${e.text}`
      update(box, { draft: mine.written })
    }).catch((err: unknown) => { end(); setProblem(String(err)) })
  }
  const toggle = () => {
    if (!on) return void start()
    setOn(false)
    // Not asked for the microphone yet: forget it. Otherwise the last words still arrive.
    if (turn.current?.written === undefined) turn.current = null
    else stop()
  }

  // Typing or sending while it listens ends it, so words are never written twice.
  useEffect(() => {
    const written = turn.current?.written
    if (written !== undefined && draft !== written) { end(); stop() }
  }, [draft])
  useShortcut("voice", () => active && desktop && toggle())
  useEscape(active && on, toggle)
  useEscape(active && !!problem, () => setProblem(""))
  useEffect(() => () => { if (turn.current) { turn.current = null; stop() } }, [])

  if (!desktop) return null
  const label = on ? "Stop voice input" : "Voice input"
  return (
    <span className="relative flex">
      {problem && (
        <span role="alert" className="glass-thick absolute right-0 bottom-full z-20 mb-2 w-72 rounded-xl border p-3 text-xs">{problem}</span>
      )}
      <InputGroupButton size="icon-sm" variant="ghost" className={on ? "rounded-full bg-yuzu text-black hover:bg-yuzu/85" : "rounded-full"}
        aria-pressed={on} aria-label={label} title={problem || `${label} (${format(binding("voice"))})`} onClick={toggle}>
        <MicIcon />
      </InputGroupButton>
    </span>
  )
}
