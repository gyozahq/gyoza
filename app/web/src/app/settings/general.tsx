import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { Rows, Section } from "@/app/page"
import { Command, Failed, Pick, Row } from "@/app/settings/parts"
import { ShortcutsSettings } from "@/app/settings/shortcuts"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { gyoza } from "@/lib/gyoza"

const THEMES = [{ value: "system", label: "Same as this Mac" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]

function setTheme(value: string) {
  if (value === "system") localStorage.removeItem("theme")
  else localStorage.setItem("theme", value)
  const dark = value === "dark" || (value === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.classList.toggle("dark", dark)
  dispatchEvent(new Event("themechange"))
}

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
  const queries = useQueryClient()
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
          <Row title="Theme"><Pick label="Theme" value={theme} options={THEMES} onChange={setTheme} /></Row>
        </Rows>
      </Section>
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
