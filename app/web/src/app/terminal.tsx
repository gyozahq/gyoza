import { useEffect, useRef, useState } from "react"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import "@xterm/xterm/css/xterm.css"
import { openShell } from "@/lib/gyoza"
import { textSize, watchTextSize } from "@/lib/text-size"

// Terminal colours that read on each theme. The background is see-through so the pane's glass shows.
const LIGHT = {
  background: "#ffffff00", foreground: "#1d1d1f", cursor: "#1d1d1f", cursorAccent: "#ffffff", selectionBackground: "#0000002e",
  black: "#1d1d1f", red: "#c0262c", green: "#197a3e", yellow: "#8a5a00", blue: "#1d5fc4", magenta: "#9b2f9b", cyan: "#0b6e80", white: "#6e6e73",
  brightBlack: "#57575c", brightRed: "#d3353a", brightGreen: "#1f8a48", brightYellow: "#9c6a00", brightBlue: "#2a70d6", brightMagenta: "#af3daf", brightCyan: "#0f7f93", brightWhite: "#8e8e93",
}
const DARK = {
  background: "#1c1c1e00", foreground: "#f5f5f7", cursor: "#f5f5f7", cursorAccent: "#1c1c1e", selectionBackground: "#ffffff3d",
  black: "#48484a", red: "#ff6b66", green: "#5fd38a", yellow: "#f2c55c", blue: "#6cabff", magenta: "#e08be0", cyan: "#5fd0e0", white: "#d1d1d6",
  brightBlack: "#8e8e93", brightRed: "#ff8a85", brightGreen: "#86e3a8", brightYellow: "#ffd87a", brightBlue: "#94c2ff", brightMagenta: "#efaaef", brightCyan: "#8ce2ee", brightWhite: "#ffffff",
}
const theme = () => (document.documentElement.classList.contains("dark") ? DARK : LIGHT)

export default function TerminalPane({ id, folder }: { id: string; folder: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [kept, setKept] = useState<boolean | null>(null)
  useEffect(() => {
    const el = host.current!
    const fontSize = () => (13 * textSize()) / 16
    const term = new Terminal({ fontSize: fontSize(), cursorBlink: true, allowTransparency: true, scrollback: 10000, theme: theme() })
    const themes = new MutationObserver(() => { term.options.theme = theme() })
    themes.observe(document.documentElement, { attributeFilter: ["class"] })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    let shell: ReturnType<typeof openShell> | undefined
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return
      fit.fit()
      if (shell) return
      shell = openShell(id, folder, term.cols, term.rows, (data) => {
        if (data) term.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
        else term.writeln("\r\n[Shell exited]")
      }, (error) => term.writeln("\r\n" + String(error)), setKept)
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
      themes.disconnect()
      unwatch()
      shell?.close()
      term.dispose()
    }
  }, [id, folder])
  return (
    <div className="flex h-full flex-col">
      {kept === false && <p className="px-3 pt-2 text-xs text-muted-foreground">This terminal ends when Gyoza quits. Install tmux to keep it running.</p>}
      <div ref={host} className="min-h-0 flex-1 p-2" />
    </div>
  )
}
