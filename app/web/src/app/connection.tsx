import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"

import { Spinner } from "@/components/ui/spinner"
import { accountBrowser, desktop } from "@/lib/gyoza"

/** In a browser: says when the computer running Gyoza cannot be reached, and reads everything again once it can. */
export function Connection() {
  const queries = useQueryClient()
  const [lost, setLost] = useState(false)
  useEffect(() => {
    if (desktop || accountBrowser) return
    let down = false, busy = false
    const check = async () => {
      if (busy || document.hidden) return
      busy = true
      const up = await fetch("./mark.svg?ping", { cache: "no-store", signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false)
      busy = false
      if (up && down) void queries.invalidateQueries()
      down = !up
      setLost(down)
    }
    const timer = setInterval(check, 5000)
    const events = ["online", "offline", "visibilitychange"]
    events.forEach((e) => addEventListener(e, check))
    return () => {
      clearInterval(timer)
      events.forEach((e) => removeEventListener(e, check))
    }
  }, [queries])
  if (!lost) return null
  return (
    <p role="status" className="glass-thick pointer-events-none fixed top-2 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1.5 text-sm whitespace-nowrap">
      <Spinner /> Connection lost. Reconnecting
    </p>
  )
}
