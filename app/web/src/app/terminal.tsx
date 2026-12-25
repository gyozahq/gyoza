import { useEffect, useRef } from "react"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import "@xterm/xterm/css/xterm.css"
import { openShell } from "@/lib/gyoza"
import { textSize, watchTextSize } from "@/lib/text-size"

export default function TerminalPane({ folder }: { folder: string }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = host.current!
    const fontSize = () => (13 * textSize()) / 16
    const term = new Terminal({ fontSize: fontSize(), cursorBlink: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    let shell: ReturnType<typeof openShell> | undefined
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return
      fit.fit()
      if (shell) return
      shell = openShell(folder, term.cols, term.rows, (data) => {
        if (data) term.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
        else term.writeln("\r\n[Shell exited]")
      }, (error) => term.writeln("\r\n" + String(error)))
      term.onData((data) => shell?.write(data))
      term.onResize(({ cols, rows }) => shell?.resize(cols, rows))
      if (el.closest("[data-current]")) term.focus()
    })
    observer.observe(el)
    const unwatch = watchTextSize(() => {
      term.options.fontSize = fontSize()
      if (el.clientWidth && el.clientHeight) fit.fit()
    })
    return () => {
      observer.disconnect()
      unwatch()
      shell?.close()
      term.dispose()
    }
  }, [folder])
  return <div ref={host} className="h-full bg-black p-2" />
}
