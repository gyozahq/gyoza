import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { desktop, gyoza } from "@/lib/gyoza"

/** Holds the screens until the engine is there. Only the first open after an install or update takes a moment. */
export function FirstOpen({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(!desktop)
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState("")
  const [tries, setTries] = useState(0)

  useEffect(() => {
    if (desktop) gyoza.engineOpen(setPercent).then(() => setReady(true), (e) => setError(String(e)))
  }, [tries])

  if (ready) return children
  if (!error && !percent) return null // an engine that is already there answers at once
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center text-sm" data-tauri-drag-region>
      {error ? (
        <>
          <p role="alert" className="text-destructive">{error}</p>
          <Button variant="outline" size="sm" onClick={() => { setError(""); setTries(tries + 1) }}>Try again</Button>
        </>
      ) : (
        <>
          <p>Setting up Gyoza. This happens once.</p>
          <div role="progressbar" aria-label="Setting up Gyoza" aria-valuenow={percent} className="h-1.5 w-64 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-yuzu" style={{ width: `${percent}%` }} />
          </div>
        </>
      )}
    </div>
  )
}
