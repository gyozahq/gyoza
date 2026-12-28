import { useState } from "react"

import { Command, CopyButton } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type Submit = {
  send: (value: string) => Promise<unknown>
  label?: string; placeholder?: string; aria?: string; sent?: string; secret?: boolean
}

/** The sign-in page's address and one-time code, for when no browser opened here, and a field for a code or key the tool asks for. */
export function SignInSteps({ url, code, submit }: { url?: string; code?: string; submit?: Submit }) {
  const [value, setValue] = useState("")
  const [note, setNote] = useState("")
  return (
    <div className="flex flex-col gap-2 text-sm">
      {url && <>
        <p className="text-muted-foreground">No browser opened? Open this address yourself{code ? " and enter the code below" : submit ? ", then paste the code it shows" : ""}.</p>
        <div className="flex items-start gap-2"><span className="min-w-0 break-all"><Command>{url}</Command></span><CopyButton text={url} /></div>
      </>}
      {code && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Enter this code on the page</span>
            <Command>{code}</Command><CopyButton text={code} />
          </div>
          <p className="text-muted-foreground">Only continue if you started this sign-in. Never share this code.</p>
        </>
      )}
      {submit && <form className="flex flex-wrap gap-2" onSubmit={(e) => {
        e.preventDefault()
        submit.send(value.trim()).then(() => { setValue(""); setNote(submit.sent ?? "Code sent.") }, () => setNote("Sign-in already ended. Try again."))
      }}>
        <Input aria-label={submit.aria ?? "Sign-in code"} placeholder={submit.placeholder ?? "Paste the code"} type={submit.secret ? "password" : "text"} autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} required />
        <Button type="submit" size="sm">{submit.label ?? "Send code"}</Button>
      </form>}
      {note && <p role="status" className="text-muted-foreground">{note}</p>}
    </div>
  )
}
