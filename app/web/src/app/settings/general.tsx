import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, useSyncExternalStore } from "react"

import { setPref, usePrefs } from "@/app/attention"
import { LearningSettings } from "@/app/learning-setup"
import { Rows, Section } from "@/app/page"
import { Command, Failed, Pick, Row } from "@/app/settings/parts"
import { BackdropRows } from "@/app/settings/backdrop-rows"
import { ShortcutsSettings } from "@/app/settings/shortcuts"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { desktop, gyoza, type Editor } from "@/lib/gyoza"
import { setTextSize, TEXT_SIZES, textSize, watchTextSize } from "@/lib/text-size"
import { setTheme, type Theme } from "@/lib/theme"

const THEMES = [{ value: "system", label: "Same as this computer" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]
const EDITORS = [
  { value: "default", label: "System default" }, { value: "vscode", label: "VS Code" }, { value: "cursor", label: "Cursor" },
  { value: "zed", label: "Zed" }, { value: "xcode", label: "Xcode" },
]

/** Follows the choice here and the sidebar's light and dark button. */
function watchTheme(changed: () => void) {
  const seen = new MutationObserver(changed)
  seen.observe(document.documentElement, { attributeFilter: ["class"] })
  addEventListener("themechange", changed)
  return () => {
    seen.disconnect()
    removeEventListener("themechange", changed)
  }
}

export function General() {
  const chosen = () => localStorage.getItem("theme") ?? "system"
  const theme = useSyncExternalStore(watchTheme, chosen, chosen)
  const size = String(useSyncExternalStore(watchTextSize, textSize, textSize))
  const prefs = usePrefs()
  const [awakeNote, setAwakeNote] = useState("")
  const queries = useQueryClient()
  const editor = useQuery({ queryKey: ["editor"], queryFn: () => gyoza.editor(), enabled: desktop })
  const setEditor = useMutation({
    mutationFn: (value: string) => gyoza.setEditor(value as Editor),
    onSuccess: (now) => queries.setQueryData(["editor"], now),
  })
  const credit = useQuery({ queryKey: ["credit"], queryFn: () => gyoza.credit() })
  const setCredit = useMutation({
    mutationFn: (on: boolean) => gyoza.credit(on ? "on" : "off"),
    onSuccess: (now) => queries.setQueryData(["credit"], now),
  })
  const newer = useQuery({ queryKey: ["app-update"], queryFn: () => gyoza.appUpdate(false), retry: false, staleTime: 300_000 })
  const update = useMutation({
    mutationFn: async () => {
      await gyoza.updateEngine()
      if (await gyoza.appUpdate(false)) await gyoza.appUpdate(true)
    },
    onSuccess: () => queries.invalidateQueries({ queryKey: ["app-update"] }),
  })

  return (
    <>
      <Section title="Appearance">
        <Rows>
          <Row title="Theme"><Pick label="Theme" value={theme} options={THEMES} onChange={(v) => setTheme(v as Theme)} /></Row>
          <Row title="Text size"><Pick label="Text size" value={size} options={TEXT_SIZES} onChange={(v) => setTextSize(Number(v))} /></Row>
          <BackdropRows />
        </Rows>
      </Section>
      <Section title="Threads">
        <Rows>
          <Row title="Notify when a thread finishes" about="A notice when a run ends and you have not opened that thread.">
            <Switch aria-label="Notify when a thread finishes" checked={prefs.finished} onCheckedChange={(on) => setPref("finished", on)} />
          </Row>
          <Row title="Notify when a thread fails" about="A notice when a run stops with an error.">
            <Switch aria-label="Notify when a thread fails" checked={prefs.failed} onCheckedChange={(on) => setPref("failed", on)} />
          </Row>
          <Row title="Notify when a thread needs an answer" about="A notice when a thread is waiting for you to reply or to run a plan.">
            <Switch aria-label="Notify when a thread needs an answer" checked={prefs.waiting} onCheckedChange={(on) => setPref("waiting", on)} />
          </Row>
          <Row title="Keep this computer awake while agents work" about="This computer stays awake until every running thread has stopped.">
            <Switch aria-label="Keep this computer awake while agents work" checked={prefs.awake} onCheckedChange={(on) => {
              setPref("awake", on)
              setAwakeNote("")
              if (on) void gyoza.keepAwake(true).then((ok) => { if (!ok) setAwakeNote("This window cannot keep this computer awake. The setting is saved for the desktop app.") })
            }} />
          </Row>
          {desktop && (
            <Row title="Editor" about="Opens a thread's folder from Changes and Search.">
              <Pick label="Editor" value={editor.data?.editor ?? "default"} options={EDITORS} disabled={!editor.data || setEditor.isPending} onChange={(v) => setEditor.mutate(v)} />
            </Row>
          )}
        </Rows>
        {awakeNote && <p className="text-sm text-muted-foreground">{awakeNote}</p>}
        {setEditor.isError && <p className="text-sm text-destructive">Could not save the editor setting.</p>}
      </Section>
      <LearningSettings />
      <ShortcutsSettings />
      <Section title="Git">
        <Rows>
          <Row title="Credit Gyoza on commits" about="Adds Gyoza as co-author on commits it makes. You stay the author.">
            <Switch aria-label="Credit Gyoza on commits" checked={credit.data?.on ?? false} disabled={!credit.data || setCredit.isPending} onCheckedChange={(on) => setCredit.mutate(on)} />
          </Row>
        </Rows>
        {credit.isError && <Failed text="Could not read this setting." retry={() => credit.refetch()} />}
        {setCredit.isError && <Failed text="That did not save." />}
      </Section>
      <Section title="Updates">
        <Rows>
          <Row title={newer.data ? `Version ${newer.data} is ready` : "Update Gyoza"} about="Updates the engine and the app together. The app restarts if there is a new version.">
            <Button size="sm" disabled={update.isPending} onClick={() => update.mutate()}>
              {update.isPending && <Spinner />} {update.isPending ? "Updating" : "Update"}
            </Button>
          </Row>
        </Rows>
        {update.isSuccess && <p className="text-sm text-good">Gyoza is up to date.</p>}
        {update.isError && <Failed text="Could not update from here." />}
        {update.isError && <p className="text-sm text-muted-foreground">Run <Command>gyoza update</Command> in a terminal instead.</p>}
      </Section>
    </>
  )
}
