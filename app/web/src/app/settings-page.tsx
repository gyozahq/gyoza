import { useNavigate, useParams } from "react-router"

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

const SECTIONS = [
  ["general", "General", General],
  ["connections", "Plans and connections", Connections],
  ["devices", "Devices", Devices],
  ["workspace", "Workspace", WorkspaceSection],
  ["copies", "Copies", Copies],
  ["vault", "Vault", VaultSection],
  ["usage", "Usage", UsageSection],
  ["privacy", "Privacy", Privacy],
] as const

/** The vault is kept for the Mac, so a paired device does not show it. */
const shown = () => SECTIONS.filter(([key]) => key !== "vault" || !localStorage.getItem("gyoza-device"))

export function SettingsPage() {
  const { section } = useParams()
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const sections = shown()
  const at = sections.find(([key]) => key === section)?.[0] ?? "general"

  return (
    <Page title="Settings">
      <Tabs orientation={mobile ? "horizontal" : "vertical"} value={at} onValueChange={(key) => navigate(`/settings/${key}`)} className="items-start gap-8 max-md:gap-4">
        <TabsList variant="line" className="sticky top-4 w-44 shrink-0 items-stretch max-md:static max-md:h-auto! max-md:w-full max-md:flex-wrap max-md:justify-start">
          {sections.map(([key, name]) => <TabsTrigger key={key} value={key} className="h-8 px-2 max-md:flex-none">{name}</TabsTrigger>)}
        </TabsList>
        {sections.map(([key, , Body]) => (
          <TabsContent key={key} value={key} className="flex min-w-0 flex-col gap-8 max-md:w-full"><Body /></TabsContent>
        ))}
      </Tabs>
    </Page>
  )
}
