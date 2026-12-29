import { useQuery } from "@tanstack/react-query"
import { ShieldQuestionIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { TOOLS } from "@/app/settings/tools"
import { resolvePrompt, useThreadState } from "@/app/thread-store"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { gyoza, type Prompt, type Tool } from "@/lib/gyoza"

function Request({ prompt, reply, stop }: { prompt: Prompt & { tool?: Tool }; reply: (message: object) => Promise<void>; stop?: boolean }) {
  const card = useRef<HTMLFieldSetElement>(null)
  // After the thread has placed its own scroll, so the buttons are on screen.
  useEffect(() => {
    const later = setTimeout(() => card.current?.scrollIntoView({ block: "nearest" }), 400)
    return () => clearTimeout(later)
  }, [])
  const who = prompt.tool ? TOOLS[prompt.tool] : "The agent"
  const [answers, set] = useState<Record<string, string>>({})
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  async function send(message: object) {
    wait(true)
    try { await reply({ id: prompt.id, ...message }) }
    catch (e) { fail(String(e)); wait(false) }
  }
  return (
    <fieldset ref={card} disabled={busy} className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
      {prompt.t === "approval" && <>
        <p className="flex items-center gap-2 font-medium"><ShieldQuestionIcon className="size-4 shrink-0 text-wait" /> {who} wants to use {prompt.name}</p>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all">{prompt.text}</pre>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void send({ decision: "once" })}>Allow once</Button>
          <Button variant="outline" onClick={() => void send({ decision: "thread" })}>Allow for this thread</Button>
          <Button variant="outline" onClick={() => void send({ decision: "deny" })}>Deny</Button>
          {stop && <Button variant="ghost" onClick={() => void send({ stop: true })}>Stop the run</Button>}
        </div>
      </>}
      {prompt.t === "question" && <>
        {prompt.questions.map((q) => (
          <div key={q.id} className="flex flex-col gap-2">
            <p className="font-medium">{q.text}</p>
            {q.options.map(({ label, description }) => {
              const values = (answers[q.id] || "").split(", ").filter(Boolean)
              const picked = values.includes(label)
              return <Button key={label} variant={picked ? "secondary" : "outline"} aria-pressed={picked} className="h-auto justify-start whitespace-normal py-1.5 text-left"
                onClick={() => set({ ...answers, [q.id]: !q.multi ? label : (picked ? values.filter(v => v !== label) : [...values, label]).join(", ") })}>
                {label} <span className="text-muted-foreground">{description}</span>
              </Button>
            })}
            <Input aria-label={q.text} type={q.secret ? "password" : "text"} placeholder="Type an answer" value={answers[q.id] ?? ""} onChange={e => set({ ...answers, [q.id]: e.target.value })} />
          </div>
        ))}
        <Button className="self-start" disabled={prompt.questions.some(q => !answers[q.id]?.trim())} onClick={() => void send({ answers })}>Send answer</Button>
      </>}
      {error && <p className="text-destructive">{error}</p>}
    </fieldset>
  )
}

/** One saved permission request by its token, answered as Needs you answers it. A notification opens it here. */
export function PromptCard({ token }: { token: string }) {
  const pending = useQuery({ queryKey: ["prompts"], queryFn: gyoza.pendingPrompts, retry: false, refetchInterval: 4_000 })
  const [answered, setAnswered] = useState(false)
  const prompt = pending.data?.find(p => p.token === token)
  if (!pending.data && !pending.error) return null
  if (answered || !prompt) return <p className="text-sm text-muted-foreground">{answered ? "Answered." : "This request has ended."}</p>
  return <Request prompt={prompt} reply={async message => {
    await gyoza.answer(prompt.folder, { ...message, token, id: prompt.id })
    setAnswered(true)
    await pending.refetch()
  }} />
}

export function TicketPrompts({ folder, thread }: { folder: string; thread?: string }) {
  const pending = useQuery({ queryKey: ["prompts", folder], queryFn: () => gyoza.prompts(folder), refetchInterval: 2000, enabled: !!folder })
  const shown = new Set(useThreadState(thread ?? "").prompts.map(p => p.id))
  const other = (prompt: { session?: string }) => !!thread && !thread.startsWith("new:") && !!prompt.session && prompt.session !== thread
  return pending.data?.filter(prompt => !shown.has(prompt.id) && !other(prompt)).map(prompt => {
    const reply = async (message: object) => {
      await gyoza.answer(folder, { ...message, token: prompt.token, id: prompt.id })
      await pending.refetch()
    }
    return <div key={prompt.token} className="flex flex-col gap-2">
      <Request prompt={prompt} reply={reply} stop />
      {prompt.t === "question" && <Button size="sm" variant="outline" className="self-start" onClick={() => void reply({ stop: true })}>Stop the run</Button>}
    </div>
  })
}

export function Prompts({ thread }: { thread: string }) {
  const { prompts, run } = useThreadState(thread)
  return prompts.map(prompt => <Request key={prompt.id} prompt={prompt} reply={async message => {
    await gyoza.reply(run, message)
    resolvePrompt(thread, prompt.id)
  }} />)
}
