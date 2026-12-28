// The paired device's key, which the app keeps here so a notice's buttons can answer without opening it.
const KEY = "/gyoza-device"

self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = data.title || "Gyoza"
  // A permission request gets Allow and Deny buttons. Platforms without buttons open its card on a tap.
  const actions = data.prompt ? [{ action: "allow", title: "Allow once" }, { action: "deny", title: "Deny" }] : []
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "./icon-192.png",
    data: { url: data.url || "./", prompt: data.prompt || null },
    actions,
  }))
})

// Sends the answer the way Needs you does: `gyoza tickets reply <folder>` through the device server.
async function answer(prompt, decision) {
  const kept = await (await caches.open("gyoza")).match(KEY)
  if (!kept) return false
  const r = await fetch("/api", {
    method: "POST",
    headers: { "X-Gyoza-Token": await kept.text() },
    body: JSON.stringify({ args: ["tickets", "reply", prompt.folder], input: JSON.stringify({ token: prompt.token, id: prompt.id, decision }) }),
  }).catch(() => null)
  return !!r && r.ok
}

async function open(url) {
  const target = new URL(url || "./", self.location.origin).href
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true })
  const shown = windows.find((w) => w.url === target) || windows.find((w) => w.url.startsWith(self.location.origin))
  if (shown) {
    await shown.focus()
    if ("navigate" in shown) await shown.navigate(target).catch(() => {})
    return
  }
  await clients.openWindow(target)
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const { url, prompt } = event.notification.data || {}
  const decision = { allow: "once", deny: "deny" }[event.action]
  // A button press answers in place. If that fails, the request's card opens instead.
  event.waitUntil(prompt && decision ? answer(prompt, decision).catch(() => false).then((ok) => ok || open(url)) : open(url))
})
