import { useState } from "react"

/** State that opens when `flag` becomes true, and can still be closed afterwards. */
export function useOpened(flag: boolean, initial = flag): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(initial || flag)
  const [was, setWas] = useState(flag)
  if (was !== flag) {
    setWas(flag)
    if (flag) setOpen(true)
  }
  return [open, setOpen]
}
