import { GitBranchIcon } from "lucide-react"
import { useState } from "react"
import { useNavigate } from "react-router"

import type { Message } from "@/app/composer"
import { threadPath } from "@/app/data"
import { InputGroupButton } from "@/components/ui/input-group"
import { gyoza, isCopy } from "@/lib/gyoza"

/** Starts a thread in a folder, in its own copy of the repo when that is switched on. */
export function useNewThread() {
  const navigate = useNavigate()
  const [own, setOwn] = useState(() => localStorage.getItem("ownCopy") === "1")
  const [problem, setProblem] = useState("")

  const start = async (folder: string, m: Message) => {
    setProblem("")
    let at = folder
    if (own && !isCopy(folder)) {
      try {
        at = (await gyoza.ownCopy(folder, m.text.slice(0, 40))).path
      } catch {
        setProblem(`Could not make a copy of this folder, so nothing was sent. Switch "Own copy" off to work in the folder itself. Your message: ${m.text}`)
        return
      }
    }
    navigate(threadPath({ id: `new:${crypto.randomUUID()}` }), { state: { ...m, folder: at } })
  }
  const toggle = (
    <InputGroupButton size="sm" variant={own ? "secondary" : "ghost"} aria-pressed={own} title="Work in a separate copy of the repo on its own branch"
      onClick={() => { localStorage.setItem("ownCopy", own ? "0" : "1"); setOwn(!own) }}>
      <GitBranchIcon /> Own copy
    </InputGroupButton>
  )
  return { start, toggle, error: problem && <p className="text-sm text-destructive">{problem}</p> }
}
