import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"

import { Rows, Section } from "@/app/page"
import { Confirm, Failed, Loading, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { gyoza } from "@/lib/gyoza"

/** Custom OpenAI-compatible endpoints Codex can run on. The key stays in the named environment variable. */
export function CustomProviders() {
  const queries = useQueryClient()
  const list = useQuery({ queryKey: ["providers"], queryFn: gyoza.providers })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [baseUrl, setBaseUrl] = useState("")
  const [envKey, setEnvKey] = useState("")
  const [model, setModel] = useState("")
  const [problem, setProblem] = useState("")
  const close = () => { setOpen(false); setName(""); setBaseUrl(""); setEnvKey(""); setModel(""); setProblem("") }
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); close() } }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [open])
  const refresh = () => Promise.all([
    queries.invalidateQueries({ queryKey: ["providers"] }),
    queries.invalidateQueries({ queryKey: ["plans"] }),
  ])
  const add = useMutation({
    mutationFn: () => gyoza.addProvider(name.trim(), baseUrl.trim(), envKey.trim(), model.trim()),
    onSuccess: () => { close(); return refresh() },
    onError: (err: unknown) => {
      setProblem(err instanceof Error ? err.message : String(err))
      requestAnimationFrame(() => document.getElementById("provider-error")?.scrollIntoView({ block: "nearest" }))
    },
  })
  const remove = useMutation({
    mutationFn: (id: string) => gyoza.removeProvider(id),
    onSuccess: refresh,
    onError: (err: unknown) => setProblem(err instanceof Error ? err.message : String(err)),
  })

  return (
    <Section title="Custom providers" action={<Button variant="outline" size="sm" onClick={() => { setProblem(""); setOpen(true) }}>Add provider</Button>}>
      {list.isPending && <Loading />}
      {list.isError && <Failed text="Could not load custom providers." retry={() => list.refetch()} />}
      {list.data?.length === 0 && !open && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No custom providers</EmptyTitle>
            <EmptyDescription>Add an OpenAI-compatible endpoint, then pick Codex on that provider in a thread or ticket.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {!!list.data?.length && (
        <Rows>
          {list.data.map((p) => (
            <Row key={p.id} title={p.name} about={<>{p.base_url} · key from {p.env_key} · {p.models.map((m) => `Codex on ${p.id}/${m}`).join(", ")}</>}>
              <Confirm label="Remove" title={`Remove ${p.name}?`} about="Threads can keep using Codex on your own plan. This provider leaves the model list." onYes={() => remove.mutate(p.id)} />
            </Row>
          ))}
        </Rows>
      )}
      {open && (
        <form className="flex flex-col gap-2 rounded-xl border px-3 py-3" onSubmit={(e) => { e.preventDefault(); setProblem(""); add.mutate() }}>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input aria-label="Name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} required />
            <Input aria-label="Base URL" placeholder="https://…/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required />
            <Input aria-label="Environment variable" placeholder="PARTICLE_API_KEY" value={envKey} onChange={(e) => setEnvKey(e.target.value)} required />
            <Input aria-label="Model id" placeholder="particle-1" value={model} onChange={(e) => setModel(e.target.value)} required />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={add.isPending}>Add</Button>
            <Button type="button" variant="ghost" size="sm" onClick={close}>Cancel</Button>
          </div>
          {problem && <div id="provider-error"><Failed text={problem} /></div>}
        </form>
      )}
      {problem && !open && <Failed text={problem} />}
      <p className="text-sm text-muted-foreground">The key is read from that environment variable and never stored by Gyoza.</p>
    </Section>
  )
}
