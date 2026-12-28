import { useState } from "react"

import { Command, CopyButton } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/** The sign-in page's address, for when no browser opened here, and a field for the code that page gives. */
export function SignInSteps({ url, send }: { url: string; send?: (code: string) => Promise<unknown> }) {
  const [code, setCode] = useState("")
  const [note, setNote] = useState("")
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="text-muted-foreground">No browser opened? Open this address yourself{send && ", then paste the code it shows"}.</p>
      <div className="flex items-center gap-2"><span className="min-w-0 truncate"><Command>{url}</Command></span><CopyButton text={url} /></div>
      {send && <form className="flex gap-2" onSubmit={(e) => {
        e.preventDefault()
        send(code.trim()).then(() => { setCode(""); setNote("Code sent.") }, () => setNote("Sign-in already ended. Try again."))
      }}>
        <Input aria-label="Sign-in code" placeholder="Paste the code" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} required />
        <Button type="submit" size="sm">Send code</Button>
      </form>}
      {note && <p role="status" className="text-muted-foreground">{note}</p>}
    </div>
  )
}
