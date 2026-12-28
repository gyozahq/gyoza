import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import { useState } from "react"

import { Confirm, Failed, Row } from "@/app/settings/parts"
import { TOOLS } from "@/app/settings/plan-row"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { clock, gyoza, type Account, type Tool } from "@/lib/gyoza"

export type AccountTool = Exclude<Tool, "grok">

/** A failed command arrives as plain text, not as an Error. */
const said = (error: unknown) => error instanceof Error ? error.message : String(error)

const useAccounts = () => useQuery({ queryKey: ["accounts"], queryFn: gyoza.accounts, staleTime: 60_000 })

function useRefresh() {
  const queries = useQueryClient()
  return () => Promise.all(["accounts", "plans", "limits"].map((key) => queries.invalidateQueries({ queryKey: [key] })))
}

const stateText = (a: Account) => a.state === "limited" && a.resets ? `At its limit until ${clock(a.resets)}`
  : a.state === "limited" ? "At its limit" : a.state === "ready" ? "Ready" : "Signed out"

/** One agent's accounts: each with its state and a switch, and a form to add another.
 *  With only the first account, it is just the Add account button. */
export function Accounts({ tool }: { tool: AccountTool }) {
  const accounts = useAccounts().data?.[tool] ?? []
  const refresh = useRefresh()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState("")
  const add = useMutation({
    mutationFn: () => gyoza.addAccount(tool, name.trim().toLowerCase()),
    onSuccess: () => { setAdding(false); setName(""); return refresh() },
  })
  const use = useMutation({ mutationFn: (account: string) => gyoza.switchAccount(tool, account), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (account: string) => gyoza.removeAccount(tool, account), onSuccess: refresh })
  const problem = add.error ?? use.error ?? remove.error

  return (
    <>
      {accounts.length > 1 && accounts.map((a) => (
        <Row key={a.name} title={`${TOOLS[tool]} · ${a.name}`}
          about={<>{a.who && <span className="block">{a.who}</span>}<span className={a.state === "ready" ? "" : "text-wait"}>{stateText(a)}</span></>}>
          {a.name !== "main" && <Confirm label="Remove" title={`Remove ${a.name}?`} about="This signs the account out. Your threads and settings stay." onYes={() => remove.mutate(a.name)} />}
          {a.current ? <Badge variant="outline" className="text-good">In use</Badge>
            : <Button size="sm" disabled={use.isPending} onClick={() => use.mutate(a.name)}>Use</Button>}
        </Row>
      ))}
      <div role="listitem" className="flex flex-col gap-2 px-3 py-2">
        {adding ? (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate() }}>
            <Input className="w-48" aria-label={`Name for the ${TOOLS[tool]} account`} placeholder="Name, e.g. work" maxLength={21} value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            <Button type="submit" size="sm" disabled={add.isPending}>{add.isPending && <Spinner />} Sign in</Button>
            {!add.isPending && <Button type="button" variant="ghost" size="sm" onClick={() => { setAdding(false); add.reset() }}>Cancel</Button>}
            {add.isPending && <span className="text-sm text-muted-foreground">Finish signing in in your browser.</span>}
          </form>
        ) : (
          <Button variant="outline" size="sm" className="self-start" onClick={() => setAdding(true)}><PlusIcon /> Add another {TOOLS[tool]} account</Button>
        )}
        {problem && <Failed text={said(problem)} />}
      </div>
    </>
  )
}

/** Under a limit message in a thread: the other accounts, one click each, then send the message again. */
export function SwitchAccount({ tool, onAgain }: { tool: AccountTool; onAgain: () => void }) {
  const accounts = useAccounts().data?.[tool] ?? []
  const refresh = useRefresh()
  const use = useMutation({ mutationFn: (account: string) => gyoza.switchAccount(tool, account), onSuccess: refresh })
  const now = accounts.find((a) => a.current)
  const others = accounts.filter((a) => !a.current && a.state !== "signed out")
  if (!others.length && !use.isSuccess) return null

  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {now && <span className="text-muted-foreground">Using {now.name}.</span>}
      {others.map((a) => (
        <Button key={a.name} variant="outline" size="sm" disabled={use.isPending} onClick={() => use.mutate(a.name)}>
          Switch to {a.name}{a.state === "limited" ? " (at its limit)" : ""}
        </Button>
      ))}
      {use.isSuccess && <Button size="sm" onClick={onAgain}>Send again</Button>}
      {use.error && <span role="alert" className="text-destructive">{said(use.error)}</span>}
    </div>
  )
}
