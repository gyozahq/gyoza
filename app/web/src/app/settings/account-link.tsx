import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"

import { Rows, Section } from "@/app/page"
import { Confirm, Failed, Row } from "@/app/settings/parts"
import { past } from "@/app/settings/past"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { gyoza, openLink, type AccountLink } from "@/lib/gyoza"

export function AccountDevices() {
  const queries = useQueryClient()
  const status = useQuery({ queryKey: ["account-link"], queryFn: gyoza.accountLink, refetchInterval: 5_000, retry: false })
  const [address, setAddress] = useState("")
  const [name, setName] = useState("")
  const [tunnel, setTunnel] = useState("")
  const [pin, setPin] = useState("")
  const [openError, setOpenError] = useState("")
  const info = status.data
  const save = (data: AccountLink) => queries.setQueryData(["account-link"], data)
  const update = useMutation({ mutationFn: (act: () => Promise<AccountLink>) => act(), onSuccess: save })
  const code = info?.code, interval = info?.interval
  useEffect(() => {
    if (!code) return
    const timer = window.setInterval(() => void gyoza.pollAccount().then(
      (data) => queries.setQueryData(["account-link"], data),
      () => void queries.invalidateQueries({ queryKey: ["account-link"] }),
    ), (interval ?? 5) * 1_000)
    return () => window.clearInterval(timer)
  }, [code, interval, queries])

  const open = (url: string) => {
    setOpenError("")
    void openLink(url).catch(() => setOpenError("Could not open the account page. Open the account service’s address in your browser."))
  }
  const error = update.error ?? status.error
  return (
    <Section title="Account and devices">
      <p className="text-sm text-muted-foreground">Find this computer on other devices signed in to the same account. Sign-in does not give access to your work. You approve each browser here.</p>
      {info && !info.linked && !code && (
        <form className="grid gap-3 rounded-xl border p-3" onSubmit={(event) => {
          event.preventDefault()
          update.mutate(() => gyoza.joinAccount(address.trim(), name.trim(), tunnel.trim(), pin.trim()))
        }}>
          <label className="grid gap-1 text-sm">Account service URL
            <Input type="url" required autoComplete="url" placeholder="https://" value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">Computer name (optional)
            <Input maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer py-2">Relay settings (optional)</summary>
            <div className="grid gap-2">
              <label className="grid gap-1">Tunnel address <Input value={tunnel} onChange={(e) => setTunnel(e.target.value)} /></label>
              <label className="grid gap-1">Tunnel key pin <Input value={pin} onChange={(e) => setPin(e.target.value)} /></label>
              <p>Use the values from your account service operator. Without a relay, this computer needs a directly reachable HTTPS address.</p>
            </div>
          </details>
          <Button type="submit" size="sm" className="w-fit" disabled={update.isPending}>Link this computer</Button>
        </form>
      )}
      {code && (
        <div className="space-y-3 rounded-xl border p-3">
          <p className="text-sm">Sign in on the account page and confirm this code:</p>
          <code className="block break-all text-lg tracking-wider select-all">{code}</code>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => open(info.verify || info.directory)}>Open account page</Button>
            <Button size="sm" variant="outline" onClick={() => update.mutate(gyoza.leaveAccount)} disabled={update.isPending}>Cancel link</Button>
          </div>
        </div>
      )}
      {info?.linked && (
        <Rows>
          <Row title={info.name} about={
            `Linked as ${info.account || "your account"}. ${!info.reached ? "Waiting for the first check-in." : `Last account check-in ${past(info.reached)}.`} ${
              [info.direct ? "Direct HTTPS is available on your network." : "No direct HTTPS address is available yet.",
                info.relay && !info.relay_ready ? "The relay still needs a client and a host certificate." : ""].filter(Boolean).join(" ")
            }`
          }>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => open(info.directory)}>Your computers</Button>
              <Confirm label="Unlink" title="Unlink this computer?" about="Account browsers lose access to this computer. Existing QR pairings are not changed." onYes={() => update.mutate(gyoza.leaveAccount)} />
            </div>
          </Row>
          {info.resume && (
            <Row title="Continue link" about={info.resume.accepted ? "Only a link reference is shared, for up to 30 minutes." : "Not confirmed by the account service. Check that Continue links are enabled on your account page."}>
              <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => update.mutate(gyoza.clearContinueThread)}>Clear link</Button>
            </Row>
          )}
          {!info.browsers.length && <Row title="No account browsers have asked for access" about="Open this computer from your account page on another device to request viewing." />}
          {info.browsers.map((browser) => (
            <Row key={browser.id} title={browser.label} about={browser.grant === "control" ? "Can view and control" : browser.ask === "control" ? "Can view · requests control" : browser.grant === "view" ? "Can view" : "Requests viewing"}>
              <div className="flex flex-wrap gap-2">
                {browser.ask && <Button size="sm" disabled={update.isPending} onClick={() => {
                  const grant = browser.ask
                  if (grant) update.mutate(() => gyoza.setBrowserAccess(browser.id, grant))
                }}>{browser.ask === "view" ? "Allow view" : "Allow control"}</Button>}
                {browser.grant === "control" && <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => update.mutate(() => gyoza.limitBrowser(browser.id))}>Take back control</Button>}
                <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => update.mutate(() => gyoza.removeBrowser(browser.id))}>{browser.grant ? "Remove access" : "Deny"}</Button>
              </div>
            </Row>
          ))}
        </Rows>
      )}
      {(error || openError || info?.error) && <Failed text={openError || (error ? String(error).replace(/^Error: /, "") : info?.error ?? "")} />}
    </Section>
  )
}
