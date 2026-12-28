import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { renderSVG } from "uqr"

import { Rows, Section } from "@/app/page"
import { Failed, Loading, past, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { gyoza, type PushInfo, type PushSubscriptionBody } from "@/lib/gyoza"

function toBase64Url(value: ArrayBuffer | null) {
  if (!value) return ""
  let raw = ""
  new Uint8Array(value).forEach((b) => { raw += String.fromCharCode(b) })
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(value: string) {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

function subscriptionBody(sub: PushSubscription): PushSubscriptionBody {
  return { endpoint: sub.endpoint, keys: { p256dh: toBase64Url(sub.getKey("p256dh")), auth: toBase64Url(sub.getKey("auth")) } }
}

const errorText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /, "")

/** The notification switch on a paired device. Browsers allow push only over HTTPS. */
function DeviceNotifications() {
  const [info, setInfo] = useState<PushInfo | null>(null)
  const [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const secure = window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window

  useEffect(() => {
    let live = true
    gyoza.pushInfo().then(async (data) => {
      if (!live) return
      setInfo(data)
      if (!secure) return
      const reg = await navigator.serviceWorker.register("./sw.js")
      const sub = await reg.pushManager.getSubscription()
      if (sub && !data.subscribed) await gyoza.savePush(subscriptionBody(sub))
      if (live) setOn(!!sub)
    }).catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [secure])

  const toggle = async (next: boolean) => {
    setError("")
    setBusy(true)
    try {
      if (!secure) throw new Error("This browser cannot show notifications here. Open Gyoza over HTTPS.")
      if (next) {
        const allowed = Notification.permission === "granted" || (await Notification.requestPermission()) === "granted"
        if (!allowed) throw new Error("Notifications are blocked for this browser. Allow them in the browser's settings, then try again.")
      }
      const reg = await navigator.serviceWorker.register("./sw.js")
      if (!next) {
        const sub = await reg.pushManager.getSubscription()
        if (sub) await sub.unsubscribe()
        await gyoza.savePush(null)
        setOn(false)
        return
      }
      if (!info?.key) throw new Error("Could not get the notification key from your Mac.")
      const key = fromBase64Url(info.key)
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      await gyoza.savePush(subscriptionBody(sub))
      setOn(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const about = secure
    ? "A notification says when a thread waits for an answer or fails, an agent waits or fails, or a ticket needs your check. Your Mac must be awake to send it."
    : info?.https
      ? "This device needs HTTPS: pair it again with a new code from your Mac to open Gyoza over HTTPS."
      : "This device needs HTTPS: turn on Tailscale on this Mac and this device, then pair again with a new code from your Mac."

  return (
    <Section title="Notifications">
      <Rows>
        <Row title="Notify me on this device" about={about}>
          <Switch aria-label="Notify me on this device" checked={on} disabled={!secure || busy || !info} onCheckedChange={toggle} />
        </Row>
      </Rows>
      {error && <Failed text={error} />}
    </Section>
  )
}

/** Phones and other computers that may use this Gyoza. Only the Mac itself can change this list. */
function MacDevices() {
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

export function Devices() {
  return localStorage.getItem("gyoza-device") ? <DeviceNotifications /> : <MacDevices />
}
