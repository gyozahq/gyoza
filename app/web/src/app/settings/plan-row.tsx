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
  const paired = Boolean((window as unknown as { __GYOZA_PAIRED__?: boolean }).__GYOZA_PAIRED__)
  const hostSignIn = Boolean((window as unknown as { __GYOZA_HOST_SIGNIN__?: boolean }).__GYOZA_HOST_SIGNIN__)
  const [signIn, setSignIn] = useState<{ url?: string; code?: string }>({})
  const run = useRef("")
  const go = useMutation({
    mutationFn: async (step: "install" | "login" | "key") => {
      const id = run.current = crypto.randomUUID()
      let last = ""
      let exitCode: number | undefined
      setSignIn({})
      await gyoza.connect(id, tool, step, (e) => {
        if (e.t === "signin") setSignIn((s) => ({ url: e.url || s.url, code: e.code || s.code }))
        else if (e.t === "out") {
          const text = e.text.replace("Paste code here if prompted >", "").trim()
          if (text) last = text
        }
        else if (e.t === "done") exitCode = e.code
      })
      if (run.current !== id) return // cancelled
      if (exitCode !== 0) throw new Error(last || "The command did not finish successfully.")
      const now = (await queries.fetchQuery({ queryKey: ["plans"], queryFn: gyoza.plans, staleTime: 0 })).find((p) => p.tool === tool)
      if (step === "install" ? !now?.installed : !now?.signed_in) throw new Error(last)
      return step === "install" && !now?.signed_in
    },
    onSuccess: (signIn) => { if (signIn) go.mutate("login") },
  })
  const cancel = () => { const id = run.current; run.current = ""; void gyoza.stop(id); go.reset() }
  const step = go.variables
  const reply = (value: string) => gyoza.reply(run.current, { code: value })
  const submit = step === "key" && tool === "codex"
    ? { send: reply, label: "Save key", placeholder: "Paste your API key", aria: "API key", sent: "Key sent.", secret: true }
    : tool === "claude" ? { send: reply } : undefined
  const about = go.isPending ? (step === "install" ? `Installing from ${maker}. This can take a few minutes.`
    : step === "key" && tool === "codex" ? "Your key goes directly to the tool's sign-in."
      : "Finish signing in in your browser. This page updates by itself.")
    : plan.signed_in ? plan.plan && plan.plan[0].toUpperCase() + plan.plan.slice(1)
      : plan.installed ? `Uses ${name}.` : paired ? "Install this tool on the host first." : `Not on this computer yet. Uses ${name}.`

  return (
    <Row
      title={<><ToolLogo tool={tool} /> {TOOLS[tool]}</>}
      about={<>
        {about}
        {plan.signed_in && !!limit && limit * 1000 > now && <span className="block text-wait">At its limit until {clock(limit)}</span>}
        {go.isError && <span role="alert" className="block text-destructive">{step === "install" ? "It did not install." : "Sign-in did not finish."} {go.error.message}</span>}
      </>}
      extra={go.isPending && step !== "install" && (signIn.url || signIn.code || submit) && <SignInSteps url={signIn.url} code={signIn.code} submit={submit} />}
    >
      {go.isPending ? <><Spinner /><Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button></>
        : plan.signed_in ? <Badge variant="outline" className="text-good">Signed in</Badge>
          : plan.installed ? <>
            {!paired && billing && (tool === "claude" || tool === "codex") && <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => go.mutate("key")}>{tool === "claude" ? "Use API billing" : "Use API key"}</Button>}
            {(!paired || (hostSignIn && tool !== "claude")) && <Button size="sm" onClick={() => go.mutate("login")}>Sign in</Button>}
          </> : !paired && <Button variant="outline" size="sm" onClick={() => setAsking(true)}>Install</Button>}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Install {TOOLS[tool]}?</AlertDialogTitle>
            <AlertDialogDescription>This runs {maker}'s own installer on this computer: <Command>{command}</Command> Then their sign-in page opens.</AlertDialogDescription>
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
