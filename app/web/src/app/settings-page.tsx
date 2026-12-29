import { Navigate, useNavigate, useParams } from "react-router"

import { SETTINGS_TABS, settingsTab } from "@/app/palette"
import { useShown } from "@/app/more-data"
import { Page } from "@/app/page"
import { Connections } from "@/app/settings/connections"
import { Copies } from "@/app/settings/copies"
import { Devices } from "@/app/settings/devices"
import { General } from "@/app/settings/general"
import { Privacy } from "@/app/settings/privacy"
import { UsageSection } from "@/app/settings/usage"
import { VaultSection } from "@/app/settings/vault"
import { WorkspaceSection } from "@/app/settings/workspace"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useIsMobile } from "@/hooks/use-mobile"
import { isPaired } from "@/lib/phone"

/** The team and its names, then the copies made on this Mac. */
function TeamAndCopies() {
  return <><WorkspaceSection /><Copies /></>
}

const BODIES = { general: General, connections: Connections, devices: Devices, team: TeamAndCopies, vault: VaultSection, usage: UsageSection, privacy: Privacy }
const SECTIONS = SETTINGS_TABS.map(([key, name]) => [key, name, BODIES[key]] as const)

/** Tabs for pages kept under More until turned on; an open one still shows. Devices always shows so pairing is easy to find. */
const ADVANCED_TABS: Partial<Record<string, string>> = { vault: "vault" }

/** The vault is kept for the Mac, so a paired device does not show it. */
const shown = (on: string[], open?: string) => SECTIONS.filter(([key]) => (key !== "vault" || !isPaired())
  && (!ADVANCED_TABS[key] || on.includes(ADVANCED_TABS[key]) || key === open))

export function SettingsPage() {
  const { section } = useParams()
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const on: string[] = useShown()
  const tab = settingsTab(section)
  const sections = shown(on, tab)
  const at = sections.find(([key]) => key === tab)?.[0] ?? sections[0][0]
  if (section && section !== at) return <Navigate replace to={`/settings/${at}`} />

  return (
    <Page title="Settings">
      <Tabs orientation={mobile ? "horizontal" : "vertical"} value={at} onValueChange={(key) => navigate(`/settings/${key}`)} className="items-start gap-8 max-md:gap-4">
        <TabsList variant="line" className="sticky top-4 w-44 shrink-0 items-stretch max-md:static max-md:h-auto! max-md:w-full max-md:grid max-md:grid-cols-2 max-md:gap-x-1 max-md:gap-y-1">
          {sections.map(([key, name]) => <TabsTrigger key={key} value={key} className="h-8 px-2 max-md:h-auto max-md:min-h-8 max-md:justify-center max-md:py-1.5 max-md:text-center max-md:text-xs max-md:whitespace-normal">{name}</TabsTrigger>)}
        </TabsList>
        {sections.map(([key, , Body]) => (
          <TabsContent key={key} value={key} className="flex min-w-0 flex-col gap-8 max-md:w-full"><Body /></TabsContent>
        ))}
      </Tabs>
    </Page>
  )
}
