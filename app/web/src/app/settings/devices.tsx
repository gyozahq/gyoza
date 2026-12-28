import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { renderSVG } from "uqr"

import { Rows, Section } from "@/app/page"
import { Failed, Loading, past, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { gyoza } from "@/lib/gyoza"

/** Phones and other computers that may use this Gyoza. Only the Mac itself can change this list. */
export function Devices() {
  const queries = useQueryClient()
  const state = useQuery({ queryKey: ["devices"], queryFn: gyoza.devices, refetchInterval: 5_000, retry: false })
  const [had, setHad] = useState(0) // devices there were when the code was made, to tell when it was used
  const code = useMutation({ mutationFn: gyoza.deviceCode, onMutate: () => setHad(state.data?.devices.length ?? 0) })
  const change = useMutation({
    mutationFn: (apply: () => Promise<unknown>) => apply(),
    onSettled: () => { code.reset(); return queries.invalidateQueries({ queryKey: ["devices"] }) },
  })
  if (state.isPending) return <Loading rows={2} />
  if (!state.data) return <p className="text-sm text-muted-foreground">Devices are managed on your Mac.</p>
  const { on, devices, address, away } = state.data as typeof state.data & { away?: boolean }
  const waiting = code.data && devices.length <= had

  return (
    <>
      <Section title="Use Gyoza from your phone or another computer">
        <Rows>
          <Row title="Allow other devices" about={`${away ? "A new device needs Tailscale too, even on the same Wi-Fi." : "They must be on the same Wi-Fi."} Turn this on only on a network you trust, since what is sent over Wi-Fi is not encrypted.`}>
            <Switch aria-label="Allow other devices" checked={on} disabled={change.isPending} onCheckedChange={(next) => change.mutate(() => gyoza.allowDevices(next))} />
          </Row>
          {on && address && (
            <Row title={`Code uses ${address}`} about={away ? "This is your Tailscale address, so it works from anywhere with Tailscale on both devices. A browser keeps its connection to one address: a device connected over Wi-Fi before needs a new code to work away from home." : "Install Tailscale on this Mac and the other device to use Gyoza away from home."} />
          )}
          {on && (
            <Row title="Connect a device" about={waiting ? "Scan this with the phone's camera, or open the address below on the other computer. It works once, for five minutes." : "It can chat, see your projects and answer agents. Your Mac does the work and must be awake."}>
              <Button size="sm" variant="outline" disabled={code.isPending} onClick={() => code.mutate()}>{waiting ? "New code" : "Show code"}</Button>
            </Row>
          )}
        </Rows>
        {on && waiting && (
          <div className="flex flex-col items-center gap-3 rounded-xl border p-5">
            <div className="size-48 overflow-hidden rounded-lg bg-white p-2" role="img" aria-label="Code to scan" dangerouslySetInnerHTML={{ __html: renderSVG(code.data.url, { border: 1 }) }} />
            <code className="text-center text-xs break-all text-muted-foreground select-all">{code.data.url}</code>
          </div>
        )}
        {(change.isError || code.isError) && <Failed text={String(change.error ?? code.error).replace(/^Error: /, "")} />}
      </Section>
      {!!devices.length && (
        <Section title="Connected devices">
          <Rows>
            {devices.map((d) => (
              <Row key={d.id} title={d.name} about={`Last used ${past(d.seen)}`}>
                <Button size="sm" variant="ghost" className="text-destructive" disabled={change.isPending} onClick={() => change.mutate(() => gyoza.removeDevice(d.id))}>Remove</Button>
              </Row>
            ))}
          </Rows>
        </Section>
      )}
    </>
  )
}
