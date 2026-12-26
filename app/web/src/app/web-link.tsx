import { useState, type ReactNode } from "react"

import { gyoza } from "@/lib/gyoza"

export function WebLink({ href, children }: { href?: string; children?: ReactNode }) {
  const [error, setError] = useState(false)
  if (!href || !/^https?:\/\//i.test(href) || !URL.canParse(href)) return <span>{children}</span>
  return (
    <>
      <a href={href} className="underline underline-offset-4" onClick={(e) => {
        e.preventDefault()
        setError(false)
        void gyoza.openUrl(href).catch(() => setError(true))
      }}>{children}</a>
      {error && <span className="text-destructive"> Could not open link.</span>}
    </>
  )
}

export const replyLinks = { a: WebLink }
