import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { accountBrowser, type BrowserAccess } from "@/lib/gyoza"

const Access = createContext<{ status: BrowserAccess; lost: boolean } | null>(null)
export const useAccountAccess = () => useContext(Access)

export function AccountAccess({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState(accountBrowser!)
  const [lost, setLost] = useState(false)
  const [error, setError] = useState("")
  const [asking, setAsking] = useState(false)
  const queries = useQueryClient()
  useEffect(() => {
    const abort = new AbortController()
    let inFlight = false, wasLost = false
    const check = async () => {
      if (inFlight || abort.signal.aborted) return
      inFlight = true
      try {
        const reply = await fetch("/auth/state", { cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3_000)]) })
        if (!reply.ok) throw new Error()
        const next: BrowserAccess = await reply.json()
        if (abort.signal.aborted) return
        setStatus(next)
        if (wasLost) void queries.invalidateQueries()
        wasLost = false
        setLost(false)
      } catch {
        if (!abort.signal.aborted) {
          wasLost = true
          setLost(true)
        }
      } finally {
        inFlight = false
      }
    }
    const closed = () => {
      setStatus({ state: "closed", grant: "" })
      void check()
    }
    const unverified = () => {
      setStatus((s) => ({ ...s, state: s.state === "closed" ? "closed" : "grace" }))
      void check()
    }
    const timer = window.setInterval(check, 3_000)
    window.addEventListener("online", check)
    window.addEventListener("gyoza-account-closed", closed)
    window.addEventListener("gyoza-account-unverified", unverified)
    void check()
    return () => {
      abort.abort()
      window.clearInterval(timer)
      window.removeEventListener("online", check)
      window.removeEventListener("gyoza-account-closed", closed)
      window.removeEventListener("gyoza-account-unverified", unverified)
    }
  }, [queries])
  const shut = status.state === "closed" || status.state === "offline" || !status.grant
  useEffect(() => {
    if (shut) queries.clear()
  }, [shut, queries])
  const ask = async () => {
    setAsking(true)
    setError("")
    try {
      const reply = await fetch("/auth/ask", { method: "POST", body: JSON.stringify({ grant: "control" }) })
      if (!reply.ok) throw new Error()
      setStatus((s) => ({ ...s, ask: "control" }))
    } catch {
      setError("Could not ask for control. Check your connection and try again.")
    } finally {
      setAsking(false)
    }
  }
  if (shut) return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <div className="glass-thick max-w-md space-y-2 rounded-xl p-5" role="status">
        <h1 className="text-lg font-semibold">{status.state === "offline" ? "Account verification unavailable" : "This browser has no access here"}</h1>
        <p className="text-sm text-muted-foreground">{status.state === "offline" ? "Your work is hidden until your account can be checked again." : "Open this computer from your account page and approve this browser on that computer."}</p>
      </div>
    </div>
  )
  return (
    <Access.Provider value={{ status, lost }}>
      <div className="flex h-full min-h-0 flex-col">
        <div className="glass-thick z-20 flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs">
          <p role="status">
            {lost ? `${status.host || "Computer"} cannot be reached. Showing the last loaded view.`
              : status.state === "grace" ? "Account verification is unavailable. Viewing only; nothing can be sent until it reconnects."
              : `${status.host || "Computer"} · ${status.grant === "control" ? "Control allowed" : status.ask ? "Control requested on the computer" : "View only"}`}
          </p>
          <div className="flex items-center gap-2">
            {status.grant === "view" && !status.ask && <Button size="xs" variant="ghost" disabled={lost || asking || status.state !== "ok"} onClick={() => void ask()}>Ask for control</Button>}
            <form method="post" action="/auth/leave"><Button type="submit" size="xs" variant="ghost" disabled={lost}>Disconnect</Button></form>
          </div>
          {error && <p role="alert" className="w-full text-destructive">{error}</p>}
        </div>
        <div className="relative min-h-0 flex-1">{children}</div>
      </div>
    </Access.Provider>
  )
}
