self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = data.title || "Gyoza"
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "./icon-192.png",
    data: { url: data.url || "./" },
  }))
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const target = new URL((event.notification.data && event.notification.data.url) || "./", self.location.origin).href
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true })
    const open = windows.find((w) => w.url === target) || windows.find((w) => w.url.startsWith(self.location.origin))
    if (open) {
      await open.focus()
      if ("navigate" in open) await open.navigate(target).catch(() => {})
      return
    }
    await clients.openWindow(target)
  })())
})
