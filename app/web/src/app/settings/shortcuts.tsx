import { useEffect, useState } from "react"

import { Rows, Section } from "@/app/page"
import { Row } from "@/app/settings/parts"
import {
  ACTIONS, availableActions, chordOf, format, isCustom, rebind, recordingNow, reset, setRecording, useBindings, type ActionId,
} from "@/app/shortcuts"
import { desktop } from "@/lib/gyoza"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"

/** Rebind one action. The next key press is the new shortcut; Escape leaves it as it was. */
function Bind({ id }: { id: ActionId }) {
  const now = useBindings()
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState("")
  const action = ACTIONS.find((a) => a.id === id)!

  useEffect(() => {
    if (!waiting) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === "Escape") {
        setRecording(null)
        setWaiting(false)
        return
      }
      if (["Meta", "Control", "Shift", "Alt"].includes(e.key)) return
      const why = rebind(id, chordOf(e))
      setError(why)
      if (!why) {
        setRecording(null)
        setWaiting(false)
      }
    }
    addEventListener("keydown", onKey, true)
    return () => removeEventListener("keydown", onKey, true)
  }, [waiting, id])

  if (action.fixed) return <Kbd>{format(now[id])}</Kbd>

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        {isCustom(id) && (
          <Button variant="ghost" size="xs" onClick={() => { reset(id); setError("") }}>Reset</Button>
        )}
        <Button
          variant="outline"
          size="sm"
          aria-label={`Change shortcut for ${action.title}`}
          onClick={() => {
            if (waiting) { setRecording(null); setWaiting(false); return }
            setError("")
            setRecording(id)
            setWaiting(true)
          }}
        >
          {waiting || recordingNow() === id ? "Press keys" : <Kbd>{format(now[id])}</Kbd>}
        </Button>
      </div>
      {error && <p className="max-w-56 text-right text-xs text-destructive">{error}</p>}
    </div>
  )
}

export function ShortcutsSettings() {
  useBindings()
  const shown = availableActions(desktop)
  const custom = shown.some((a) => isCustom(a.id))
  return (
    <Section title="Shortcuts" action={custom ? <Button variant="ghost" size="xs" onClick={() => reset()}>Reset all</Button> : undefined}>
      <Rows>
        {shown.map((a) => (
          <Row key={a.id} title={a.title} about={a.about}>
            <Bind id={a.id} />
          </Row>
        ))}
      </Rows>
    </Section>
  )
}
