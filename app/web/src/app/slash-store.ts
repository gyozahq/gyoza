import { useEffect, useState } from "react"

import { gyoza, type Tool } from "@/lib/gyoza"

export type Slash = { name: string; about: string; kind: string; insert: string }

/** `/` at the start, still naming the command: no space yet. */
const slashQuery = (text: string) => {
  const m = text.match(/^\/([^\s]*)$/)
  return m ? m[1].toLowerCase() : null
}

export function useSlash(folder: string, tool: Tool, draft: string) {
  const [all, setAll] = useState<Slash[]>([])
  const [pick, setPick] = useState(0)
  const [error, setError] = useState("")
  const [shut, setShut] = useState(false)
  const q = slashQuery(draft)
  const rows = all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.insert.toLowerCase().includes(q))
  const open = q !== null && !shut && rows.length > 0 // anything else that starts with / is an ordinary message

  useEffect(() => {
    let gone = false
    gyoza.commands(folder, tool).then(
      (list) => { if (!gone) { setAll(list); setError("") } },
      (e) => { if (!gone) { setError(String(e).replace(/^Error: /, "")) } },
    )
    return () => { gone = true }
  }, [folder, tool])

  const reset = `${q}\0${tool}\0${folder}`
  const [key, setKey] = useState(reset)
  if (key !== reset) {
    setKey(reset)
    setPick(0)
    setShut(false)
  }

  return { open, rows, pick, setPick, error, setError, close: () => setShut(true) }
}
