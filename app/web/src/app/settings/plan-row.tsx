import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"

import { ToolLogo } from "@/app/marks"
import { SignInSteps } from "@/app/settings/sign-in"
import { Command, Row } from "@/app/settings/parts"
import { TOOLS } from "@/app/settings/tools"
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { clock, gyoza, type Plan, type Tool } from "@/lib/gyoza"
import { useNow } from "@/lib/now"

const FROM: Record<Tool, [plan: string, maker: string, install: string]> = {
  claude: ["your Claude subscription", "Anthropic", "curl -fsSL https://claude.ai/install.sh | bash"],
  codex: ["your ChatGPT subscription", "OpenAI", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"],
  grok: ["your Grok subscription", "xAI", "curl -fsSL https://x.ai/cli/unified/install.sh | bash"],
}

/** One agent: installed or not, signed in or not, with the button for the next step. */
export function PlanRow({ plan, limit, billing }: { plan: Plan; limit?: number; billing?: boolean }) {
  const { tool } = plan
  const [name, maker, command] = FROM[tool]
  const queries = useQueryClient()
  const [asking, setAsking] = useState(false)
  const now = useNow()
  const [url, setUrl] = useState("")
  const run = useRef("")
  const go = useMutation({
    mutationFn: async (step: "install" | "login" | "key") => {
      const id = run.current = crypto.randomUUID()
      let last = ""
      setUrl("")
      await gyoza.connect(id, tool, step, (e) => {
        if (e.t !== "out") return
        const link = e.text.match(/https:\/\/\S+/)?.[0]
        if (link) { if (step !== "install") setUrl(link) }
        else if (e.text.trim()) last = e.text.replace("Paste code here if prompted >", "").trim()
      })
      if (run.current !== id) return // cancelled
      const now = (await queries.fetchQuery({ queryKey: ["plans"], queryFn: gyoza.plans, staleTime: 0 })).find((p) => p.tool === tool)
      if (step === "install" ? !now?.installed : !now?.signed_in) throw new Error(last)
      return step === "install" && !now?.signed_in
    },
    onSuccess: (signIn) => { if (signIn) go.mutate("login") },
  })
  const cancel = () => { const id = run.current; run.current = ""; void gyoza.stop(id); go.reset() }
  const step = go.variables
  const about = go.isPending ? (step === "install" ? `Installing from ${maker}. This can take a few minutes.` : "Finish signing in in your browser. This page updates by itself.")
    : plan.signed_in ? plan.plan && plan.plan[0].toUpperCase() + plan.plan.slice(1)
      : plan.installed ? `Uses ${name}.` : `Not on this Mac yet. Uses ${name}.`

  return (
    <Row
      title={<><ToolLogo tool={tool} /> {TOOLS[tool]}</>}
      about={<>
        {about}
        {plan.signed_in && !!limit && limit * 1000 > now && <span className="block text-wait">At its limit until {clock(limit)}</span>}
        {go.isError && <span role="alert" className="block text-destructive">{step === "install" ? "It did not install." : "Sign-in did not finish."} {go.error.message}</span>}
      </>}
      extra={go.isPending && step !== "install" && url && <SignInSteps key={url} url={url} send={tool === "claude" ? (code) => gyoza.reply(run.current, { code }) : undefined} />}
    >
      {go.isPending ? <><Spinner /><Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button></>
        : plan.signed_in ? <Badge variant="outline" className="text-good">Signed in</Badge>
          : plan.installed ? <>
            {billing && tool === "claude" && <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => go.mutate("key")}>Use API billing</Button>}
            <Button size="sm" onClick={() => go.mutate("login")}>Sign in</Button>
          </> : <Button variant="outline" size="sm" onClick={() => setAsking(true)}>Install</Button>}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Install {TOOLS[tool]}?</AlertDialogTitle>
            <AlertDialogDescription>This runs {maker}'s own installer on this Mac: <Command>{command}</Command> Then their sign-in page opens.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={() => { setAsking(false); go.mutate("install") }}>Install</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Row>
  )
}
