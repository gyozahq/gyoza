import { useEffect, useState } from "react"

import { AccountAccess } from "@/app/account-access"
import { accountBrowser, desktop } from "@/lib/gyoza"

/** In a browser, an app opened without the token `gyoza web` printed cannot read anything. */
export function WebAccess({ children }: { children: React.ReactNode }) {
  const [blocked, setBlocked] = useState(() => !desktop && !localStorage.getItem("gyoza-device") && !sessionStorage.getItem("gyoza-token"))
  useEffect(() => {
    if (desktop) return
    const block = () => setBlocked(true)
    addEventListener("gyoza-unauthorized", block)
    return () => removeEventListener("gyoza-unauthorized", block)
  }, [])
  if (accountBrowser) return <AccountAccess>{children}</AccountAccess>
  if (!blocked) return children
  return (
    <div data-page="" className="flex h-full items-center justify-center px-6">
      <div className="flex max-w-md flex-col gap-2 text-center">
        <h1 className="text-lg font-semibold">Open the link from your terminal</h1>
        <p className="text-sm text-muted-foreground">
          Gyoza web only works from the address printed by <code className="rounded bg-muted px-1 py-0.5">gyoza web</code>.
          Open that full link in this browser, including its <code className="rounded bg-muted px-1 py-0.5">?t=…</code> part.
        </p>
      </div>
    </div>
  )
}
