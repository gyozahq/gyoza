import { useSearchParams } from "react-router"

import { Add } from "@/app/knowledge/add"
import { countWaiting, useNotNow, useWaiting } from "@/app/knowledge/data"
import { Everything } from "@/app/knowledge/everything"
import { Learned } from "@/app/knowledge/learned"
import { WaitingList } from "@/app/knowledge/waiting"
import { Page } from "@/app/page"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

export function KnowledgePage() {
  const [params, setParams] = useSearchParams()
  const notNow = useNotNow()
  const count = countWaiting(useWaiting().data, notNow)

  return (
    <Page wide title="Knowledge" about="The files and memory your agents read, and the changes waiting for you.">
      <Tabs value={params.get("tab") ?? "everything"} onValueChange={(tab) => setParams({ tab: String(tab) }, { replace: true })} className="gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="everything">Everything</TabsTrigger>
          <TabsTrigger value="learned">Learned</TabsTrigger>
          <TabsTrigger value="waiting">Waiting for you {count > 0 && <Badge className="bg-wait text-background">{count}</Badge>}</TabsTrigger>
        </TabsList>
        <Add />
        </div>
        <TabsContent value="learned"><Learned /></TabsContent>
        <TabsContent value="everything"><Everything /></TabsContent>
        <TabsContent value="waiting"><WaitingList notNow={notNow} /></TabsContent>
      </Tabs>
    </Page>
  )
}
