import { del, get, set } from "idb-keyval"
import { useSyncExternalStore } from "react"

/** What sits behind Home. The choice is a preference; a person's own picture or video stays in this app's storage. */
export type Backdrop = { kind: "none" | "koi" | "file"; strength: "faint" | "soft" | "clear"; file?: string; tint?: string }

const KEY = "backdrop"
const START: Backdrop = { kind: "koi", strength: "faint" }
let raw: string | null = null
let now = START

function read(): Backdrop {
  const saved = localStorage.getItem(KEY)
  if (saved !== raw) {
    raw = saved
    now = saved ? { ...START, ...(JSON.parse(saved) as Partial<Backdrop>) } : START
  }
  return now
}

export function setBackdrop(change: Partial<Backdrop>) {
  localStorage.setItem(KEY, JSON.stringify({ ...read(), ...change }))
  dispatchEvent(new Event(KEY))
}

export function useBackdrop() {
  return useSyncExternalStore((changed) => {
    addEventListener(KEY, changed)
    return () => removeEventListener(KEY, changed)
  }, read)
}

const POND = "#1f7f7a"

/** The one colour the app borrows from what is behind Home. */
export const tintOf = ({ kind, tint }: Backdrop) => (kind === "koi" ? POND : kind === "file" ? tint : undefined)

/** The most common strong colour in a picture, or in the first frame of a video. */
async function mainColour(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const video = file.type.startsWith("video/")
    const shown = video ? Object.assign(document.createElement("video"), { muted: true, preload: "auto" }) : new Image()
    await new Promise((ready, failed) => {
      shown.addEventListener(video ? "loadeddata" : "load", ready, { once: true })
      shown.addEventListener("error", failed, { once: true })
      shown.src = url
    })
    const canvas = Object.assign(document.createElement("canvas"), { width: 32, height: 32 })
    const pen = canvas.getContext("2d")!
    pen.drawImage(shown, 0, 0, 32, 32)
    const { data } = pen.getImageData(0, 0, 32, 32)
    const hues = Array.from({ length: 12 }, () => [0, 0, 0, 0])
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
      const most = Math.max(r, g, b)
      const range = most - Math.min(r, g, b)
      if (range < 12) continue
      const hue = most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4
      const group = hues[Math.floor(hue * 2) % 12]
      ;[r, g, b, 1].forEach((v, n) => { group[n] += v * range })
    }
    const [r, g, b, all] = hues.reduce((best, h) => (h[3] > best[3] ? h : best))
    return all ? `rgb(${Math.round(r / all)} ${Math.round(g / all)} ${Math.round(b / all)})` : undefined
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function keepFile(file: File) {
  const tint = await mainColour(file)
  await set(KEY, file)
  setBackdrop({ kind: "file", file: `${file.name}:${file.lastModified}`, tint })
}

export const savedFile = () => get<File>(KEY)

export async function forgetFile() {
  await del(KEY)
  setBackdrop({ kind: "none", file: undefined })
}
