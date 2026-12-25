import { useQuery } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useRef, useState } from "react"

import { savedFile, tintOf, useBackdrop } from "@/lib/backdrop"
import { cn } from "@/lib/utils"

// The pond hands its frames to us, so it can run slower and rest without disappearing.
const pond = window as unknown as { __koiManual?: boolean; __koiFrame?: (seconds: number) => void }
const KoiPond = lazy(() => { pond.__koiManual = true; return import("@hxlfed/koipond").then((m) => ({ default: m.KoiPond })) })
const FRAME = 1000 / 30
const REST = { home: 60_000, elsewhere: 6_000 }

/** Draws the pond while someone is here. It rests on its last frame once nobody has moved for a while. */
function useSwim(on: boolean, rest: number) {
  useEffect(() => {
    if (!on) return
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    let raf = 0, last = 0, moved = performance.now()
    const draw = (now: number) => {
      raf = 0
      if (!last || now - last >= FRAME - 2) {
        pond.__koiFrame?.(last ? Math.min(0.1, (now - last) / 1000) : 1 / 60)
        if (pond.__koiFrame) last = now
      }
      if (still ? !last : now - moved < rest) raf = requestAnimationFrame(draw)
      else last = 0
    }
    const wake = () => { moved = performance.now(); if (!raf && !still) raf = requestAnimationFrame(draw) }
    raf = requestAnimationFrame(draw)
    addEventListener("pointermove", wake)
    addEventListener("pointerdown", wake)
    addEventListener("resize", wake)
    return () => { cancelAnimationFrame(raf); removeEventListener("pointermove", wake); removeEventListener("pointerdown", wake); removeEventListener("resize", wake) }
  }, [on, rest])
}
const AWAY = { faint: "opacity-10", soft: "opacity-20", clear: "opacity-40" }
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

const CONTROLS = "a,button,input,textarea,label,[data-slot=item-group],[data-slot=input-group],[data-slot=sidebar-container],[role=menu],[role=listbox],[role=dialog]"

/** The page sits on top of the water, so the pointer is passed down to it. Presses count only on empty space. */
function useTouchWater(on: boolean) {
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!on) return
    const pass = (e: PointerEvent) => {
      if (e.type === "pointerdown" && (e.button !== 0 || (e.target as Element).closest(CONTROLS))) return
      const { clientX, clientY, pointerType } = e
      layer.current?.querySelector("canvas")?.dispatchEvent(new PointerEvent(e.type, { clientX, clientY, pointerType }))
    }
    addEventListener("pointermove", pass)
    addEventListener("pointerdown", pass)
    return () => { removeEventListener("pointermove", pass); removeEventListener("pointerdown", pass) }
  }, [on])
  return layer
}

/** The quiet picture behind every page, sidebar included. Fainter away from Home, where people read. */
export function Backdrop({ home }: { home: boolean }) {
  const { kind, strength, file } = useBackdrop()
  const used = useInUse()
  const water = useTouchWater(used && kind === "koi")
  useSwim(used && kind === "koi", home ? REST.home : REST.elsewhere)
  if (kind === "none") return null
  return (
    <div ref={water} aria-hidden className={cn("backdrop pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-700", (home ? STRENGTH : AWAY)[strength])}>
      {kind === "koi"
        ? <Suspense><KoiPond style={{ height: "100%" }} fish={7} pads={3} petals={4} minnows={0} rain={0} border={false} scale={0.35} cursor={false} /></Suspense>
        : <OwnFile id={file} />}
    </div>
  )
}
