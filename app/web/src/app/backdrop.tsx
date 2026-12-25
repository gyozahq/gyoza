import { useQuery } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useState } from "react"

import { savedFile, tintOf, useBackdrop } from "@/lib/backdrop"
import { cn } from "@/lib/utils"

const KoiPond = lazy(() => import("@hxlfed/koipond").then((m) => ({ default: m.KoiPond })))
const STRENGTH = { faint: "opacity-20", soft: "opacity-40", clear: "opacity-75" }

function OwnFile({ id }: { id?: string }) {
  const file = useQuery({ queryKey: ["backdrop", id], queryFn: async () => (await savedFile()) ?? null, staleTime: Infinity })
  const [url, setUrl] = useState("")
  useEffect(() => {
    if (!file.data) return
    const made = URL.createObjectURL(file.data)
    setUrl(made)
    return () => URL.revokeObjectURL(made)
  }, [file.data])
  if (!url || !file.data) return null
  return file.data.type.startsWith("video/")
    ? <video src={url} className="size-full object-cover" autoPlay={!matchMedia("(prefers-reduced-motion: reduce)").matches} loop muted playsInline />
    : <img src={url} alt="" className="size-full object-cover" />
}

/** True while this window is the one in use. Moving pictures rest otherwise, so they cost nothing in the background. */
function useInUse() {
  const [used, setUsed] = useState(() => document.hasFocus())
  useEffect(() => {
    let rest = 0
    const on = () => { clearTimeout(rest); setUsed(true) }
    const off = () => { rest = window.setTimeout(() => setUsed(false), 2000) }
    addEventListener("focus", on)
    addEventListener("blur", off)
    return () => { clearTimeout(rest); removeEventListener("focus", on); removeEventListener("blur", off) }
  }, [])
  return used
}

/** Gives the glass, menus and selection on every page a touch of the background's colour. */
export function useTint() {
  const tint = tintOf(useBackdrop())
  useEffect(() => {
    if (tint) document.documentElement.style.setProperty("--tint", tint)
    else document.documentElement.style.removeProperty("--tint")
  }, [tint])
}

/** The quiet picture behind Home, sidebar included. It never takes clicks and fades out around the text. */
export function Backdrop({ shown }: { shown: boolean }) {
  const { kind, strength, file } = useBackdrop()
  const used = useInUse()
  if (kind === "none") return null
  return (
    <div aria-hidden className={cn("backdrop pointer-events-none absolute inset-0 overflow-hidden transition-[opacity,display] transition-discrete duration-700 starting:opacity-0", STRENGTH[strength], (!shown || (kind === "koi" && !used)) && "hidden opacity-0")}>
      {kind === "koi"
        ? <Suspense><KoiPond style={{ height: "100%" }} fish={7} pads={3} petals={4} minnows={0} rain={0} border={false} scale={0.35} interactive={false} cursor={false} scrollCurrent={false} /></Suspense>
        : <OwnFile id={file} />}
    </div>
  )
}
