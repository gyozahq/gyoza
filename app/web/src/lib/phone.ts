const KEY = "gyoza-device"

/** Whether this browser was paired from a Mac, so commands kept for the Mac stay hidden. */
export const isPaired = () => !!localStorage.getItem(KEY)

/** A Home Screen app may not get the browser's storage, so a paired device's key is also kept as a cookie. */
export function keepSignedIn() {
  const key = localStorage.getItem(KEY)
  if (key) document.cookie = `${KEY}=${key}; path=/; max-age=34560000; SameSite=Lax`
  else {
    const kept = document.cookie.split("; ").find((c) => c.startsWith(KEY + "="))
    if (kept) localStorage.setItem(KEY, kept.slice(KEY.length + 1))
  }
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
