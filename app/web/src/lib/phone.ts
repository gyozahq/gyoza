const KEY = "gyoza-device"

/** Whether this browser is using another computer, so commands kept for that computer stay hidden. */
export const isPaired = () => !!(window as Window & { __GYOZA_ACCOUNT__?: unknown }).__GYOZA_ACCOUNT__ || !!localStorage.getItem(KEY)

/** A Home Screen app may not get the browser's storage, so a paired device's key is also kept as a cookie. */
export function keepSignedIn() {
  let key = localStorage.getItem(KEY)
  if (key) document.cookie = `${KEY}=${key}; path=/; max-age=34560000; SameSite=Lax`
  else {
    const kept = document.cookie.split("; ").find((c) => c.startsWith(KEY + "="))
    if (kept) localStorage.setItem(KEY, key = kept.slice(KEY.length + 1))
  }
  // The service worker cannot read this storage, so it finds the key here to answer from a notification.
  if (key && "caches" in window) void caches.open("gyoza").then((c) => c.put("/" + KEY, new Response(key))).catch(() => {})
}

/** iPhone draws the keyboard over the page, so the app takes the height that is left above it. */
export function fitKeyboard() {
  const view = window.visualViewport
  if (!view) return
  view.addEventListener("resize", () => {
    const root = document.getElementById("root")!
    const covered = window.innerWidth < 768 && view.scale === 1 && window.innerHeight - view.height > 100
    root.style.height = covered ? `${view.height}px` : ""
    if (!covered) return
    window.scrollTo(0, 0)
    document.activeElement?.scrollIntoView({ block: "nearest" })
  })
}
