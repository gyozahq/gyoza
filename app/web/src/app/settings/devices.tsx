import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { renderSVG } from "uqr"

import { Rows, Section } from "@/app/page"
import { AccountDevices } from "@/app/settings/account-link"
import { past } from "@/app/settings/past"
import { Failed, Loading, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { accountBrowser, gyoza, type PushInfo, type PushSubscriptionBody } from "@/lib/gyoza"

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
      if (!info?.key) throw new Error("Could not get the notification key from the computer running Gyoza.")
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
    ? "A notification says when a thread waits for an answer or fails, an agent waits or fails, or a ticket needs your check. The computer running Gyoza must be awake to send it."
    : info?.https
      ? "This device needs HTTPS: pair it again with a new code from the computer running Gyoza to open Gyoza over HTTPS."
      : "This device needs HTTPS: turn on Tailscale on this device and the computer running Gyoza, then pair again with a new code from it."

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

/** The one-use code as a QR code and address. */
function CodeCard({ url, warning }: { url: string; warning?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border p-5">
      <div className="size-48 overflow-hidden rounded-lg bg-white p-2" role="img" aria-label="Code to scan" dangerouslySetInnerHTML={{ __html: renderSVG(url, { border: 1 }) }} />
      <code className="text-center text-xs break-all text-muted-foreground select-all">{url}</code>
      {url.startsWith("http:") && warning && <p role="alert" className="text-center text-xs text-destructive">{warning}</p>}
    </div>
  )
}

function PairBody() {
  const queries = useQueryClient()
  const state = useQuery({ queryKey: ["devices"], queryFn: gyoza.devices, retry: false })
  const allow = useMutation({
    mutationFn: gyoza.allowDevices,
    onSuccess: (data) => queries.setQueryData(["devices"], data),
  })
  const code = useMutation({ mutationFn: gyoza.deviceCode })
  const make = code.mutate
  const on = state.data?.on
  useEffect(() => { if (on) make() }, [on, make]) // a new code each time the dialog opens
  return (
    <>
      <DialogHeader>
        <DialogTitle>Pair a device</DialogTitle>
        <DialogDescription>A phone or another computer can use this Gyoza while this computer is awake.</DialogDescription>
      </DialogHeader>
      {state.isPending && <Loading rows={1} />}
      {state.isError && <p className="text-sm text-muted-foreground">Devices are managed on this computer.</p>}
      {state.data && !on && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">Allow other devices to connect a phone or another computer on this network.</p>
          <Button size="sm" disabled={allow.isPending} onClick={() => allow.mutate(true)}>{allow.isPending && <Spinner />} Allow other devices</Button>
        </div>
      )}
      {allow.isError && <Failed text={String(allow.error).replace(/^Error: /, "")} />}
      {on && code.isPending && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Making a code</p>}
      {on && code.isError && <Failed text={String(code.error).replace(/^Error: /, "")} />}
      {on && code.data && <CodeCard url={code.data.url} warning={code.data.warning} />}
      {on && code.data && <p className="text-xs text-muted-foreground">Scan it with the phone's camera, or open the address on the other computer. It works once, for five minutes.</p>}
    </>
  )
}

/** Shows a code to pair a phone or another computer from anywhere in the app. */
export function PairDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">{open && <PairBody />}</DialogContent>
    </Dialog>
  )
}

/** A device's name, saved when Enter is pressed or the box is left. */
function DeviceName({ device, onSave }: { device: { name: string }; onSave: (name: string) => void }) {
  return (
    <Input
      key={device.name} aria-label={`Name of ${device.name}`} defaultValue={device.name} className="h-8 w-44"
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={(e) => {
        const next = e.target.value.trim()
        if (next && next !== device.name) onSave(next)
        else e.target.value = device.name
      }}
    />
  )
}

/** Phones and other computers that may use this Gyoza. Only the host computer can change this list. */
function HostDevices() {
  const queries = useQueryClient()
  const state = useQuery({ queryKey: ["devices"], queryFn: gyoza.devices, refetchInterval: 5_000, retry: false })
  const [had, setHad] = useState(0) // devices there were when the code was made, to tell when it was used
  const code = useMutation({ mutationFn: gyoza.deviceCode, onMutate: () => setHad(state.data?.devices.length ?? 0) })
  const change = useMutation({
    mutationFn: (apply: () => Promise<unknown>) => apply(),
    onSettled: () => { code.reset(); return queries.invalidateQueries({ queryKey: ["devices"] }) },
  })
  if (state.isPending) return <Loading rows={2} />
  if (!state.data) return <p className="text-sm text-muted-foreground">Devices are managed on this computer.</p>
  const { on, devices, address, away, https } = state.data as typeof state.data & { away?: boolean }
  const waiting = code.data && devices.length <= had

  return (
    <>
      <Section title="Use Gyoza from your phone or another computer">
        <Rows>
          <Row title="Allow other devices" about={`${away ? "A new device needs Tailscale too, even on the same Wi-Fi." : "They must be on the same Wi-Fi."} ${https ? "Devices connect over HTTPS on your Tailscale address." : away ? "Devices connect over plain HTTP until HTTPS certificates are on for your tailnet." : "Turn this on only on a network you trust, since what is sent over Wi-Fi is not encrypted."}`}>
            <Switch aria-label="Allow other devices" checked={on} disabled={change.isPending} onCheckedChange={(next) => change.mutate(() => gyoza.allowDevices(next))} />
          </Row>
          {on && address && (
            <Row title={`Code uses ${address}`} about={away ? "This is your Tailscale address, so it works from anywhere with Tailscale on both devices. A browser keeps its connection to one address: a device connected over Wi-Fi before needs a new code to work away from home." : "Install Tailscale on this computer and the other device to use Gyoza away from home."} />
          )}
          {on && (
            <Row title="Connect a device" about={waiting ? "Scan this with the phone's camera, or open the address below on the other computer. It works once, for five minutes." : "It can chat, see your projects and answer agents. This computer does the work and must be awake."}>
              <Button size="sm" variant="outline" disabled={code.isPending} onClick={() => code.mutate()}>{waiting ? "New code" : "Show code"}</Button>
            </Row>
          )}
        </Rows>
        {on && waiting && <CodeCard url={code.data.url} warning={code.data.warning} />}
        {(change.isError || code.isError) && <Failed text={String(change.error ?? code.error).replace(/^Error: /, "")} />}
      </Section>
      {!!devices.length && (
        <Section title="Connected devices">
          <Rows>
            {devices.map((d) => (
              <Row key={d.id} title={<DeviceName device={d} onSave={(name) => change.mutate(() => gyoza.renameDevice(d.id, name))} />} about={`Last used ${past(d.seen)}`}>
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
  if (accountBrowser) return <p className="text-sm text-muted-foreground">Account and device access is managed on the computer running Gyoza.</p>
  return localStorage.getItem("gyoza-device") ? <DeviceNotifications /> : <><AccountDevices /><HostDevices /></>
}
