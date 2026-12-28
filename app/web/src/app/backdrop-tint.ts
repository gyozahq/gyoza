import { useEffect } from "react"

import { tintOf, useBackdrop } from "@/lib/backdrop"

/** Gives the glass, menus and selection on every page a touch of the background's colour. */
export function useTint() {
  const tint = tintOf(useBackdrop())
  useEffect(() => {
    if (tint) document.documentElement.style.setProperty("--tint", tint)
    else document.documentElement.style.removeProperty("--tint")
  }, [tint])
}
