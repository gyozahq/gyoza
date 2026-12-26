import { useRef, useState } from "react"

import { Failed, Pick, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { type Backdrop, forgetFile, keepFile, setBackdrop, useBackdrop } from "@/lib/backdrop"

const STRENGTHS = [{ value: "faint", label: "Faint" }, { value: "soft", label: "Soft" }, { value: "clear", label: "Clear" }]

/** Settings for the picture behind Home. */
export function BackdropRows() {
  const { kind, strength, file } = useBackdrop()
  const input = useRef<HTMLInputElement>(null)
  const [failed, setFailed] = useState(false)
  const kinds = [{ value: "none", label: "None" }, { value: "koi", label: "Koi pond" }, { value: "file", label: file ? "Your file" : "Your image or video" }]
  const choose = (value: string) => (value === "file" && !file ? input.current?.click() : setBackdrop({ kind: value as Backdrop["kind"] }))
  return (
    <>
      <Row title="Home background" about="A live pond, or any picture or video of yours. Your file stays on this computer.">
        {kind === "file" && <Button variant="ghost" size="sm" onClick={() => void forgetFile()}>Remove</Button>}
        {kind === "file" && <Button variant="ghost" size="sm" onClick={() => input.current?.click()}>Change</Button>}
        <Pick label="Home background" value={kind} options={kinds} onChange={choose} />
        <input ref={input} type="file" accept="image/*,video/*" hidden onChange={(e) => {
          const picked = e.target.files?.[0]
          e.target.value = ""
          setFailed(false)
          if (picked) keepFile(picked).catch(() => setFailed(true))
        }} />
      </Row>
      {kind !== "none" && <Row title="Background strength"><Pick label="Background strength" value={strength} options={STRENGTHS} onChange={(v) => setBackdrop({ strength: v as Backdrop["strength"] })} /></Row>}
      {failed && <Failed text="That file could not be saved." />}
    </>
  )
}
