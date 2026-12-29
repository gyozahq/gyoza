import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { useProjects } from "@/app/data"
import { Rows, Section } from "@/app/page"
import { Confirm, Failed, Loading, Pick, Row } from "@/app/settings/parts"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { gyoza } from "@/lib/gyoza"

const folderName = (path: string) => path.split("/").filter(Boolean).pop() || path
const problemOf = (err: unknown) => {
  const said = err instanceof Error ? err.message
    : typeof err === "string" ? err
    : err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : ""
  return said.trim() || "Could not save the secret. Check the Keychain and try again."
}

/** Secrets the agents in a project get as environment variables. A value is never shown again once added. */
export function VaultSection() {
  const queries = useQueryClient()
  const list = useQuery({ queryKey: ["vault"], queryFn: gyoza.vault })
  const projects = useProjects().data ?? []
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [scope, setScope] = useState("all")
  const [value, setValue] = useState("")
  const [problem, setProblem] = useState("")
  const close = () => { setOpen(false); setName(""); setScope("all"); setValue(""); setProblem("") }
  const refresh = () => queries.invalidateQueries({ queryKey: ["vault"] })
  const add = useMutation({
    mutationFn: () => gyoza.setVault(name.trim(), value, scope === "all" ? "" : scope),
    onSuccess: () => { close(); return refresh() },
    onError: (err: unknown) => setProblem(problemOf(err)),
  })
  const remove = useMutation({
    mutationFn: ({ name, scope }: { name: string; scope: string }) => gyoza.removeVault(name, scope),
    onSuccess: refresh,
    onError: (err: unknown) => setProblem(problemOf(err)),
  })
  const scopes = [{ value: "all", label: "All projects" }, ...projects.map((p) => ({ value: p.path, label: p.name || folderName(p.path) }))]

  return (
    <Section title="Vault" action={<Button variant="outline" size="sm" onClick={() => { setProblem(""); setOpen(true) }}>Add</Button>}>
      {list.isPending && <Loading />}
      {list.isError && <Failed text="Could not load the vault." retry={() => list.refetch()} />}
      {list.data?.names.length === 0 && !open && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>Nothing in the vault</EmptyTitle>
            <EmptyDescription>Add a secret, like a test database URL, and every agent run in that project gets it as an environment variable.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {!!list.data?.names.length && (
        <Rows>
          {list.data.names.map((v) => (
            <Row key={v.scope + v.name} title={v.name} about={v.scope === "all" ? "All projects" : folderName(v.scope)}>
              <Confirm label="Remove" title={`Remove ${v.name}?`} about="Agents stop getting it from their next run." onYes={() => remove.mutate(v)} />
            </Row>
          ))}
        </Rows>
      )}
      {open && (
        <form className="flex flex-col gap-2 rounded-xl border px-3 py-3" onSubmit={(e) => { e.preventDefault(); setProblem(""); add.mutate() }}>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input aria-label="Name" placeholder="TEST_DATABASE_URL" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} required />
            <Pick label="Scope" value={scope} options={scopes} onChange={setScope} />
          </div>
          <Input aria-label="Value" type="password" autoComplete="off" placeholder="Value" value={value} onChange={(e) => setValue(e.target.value)} required />
          {problem && <Failed text={problem} />}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={add.isPending}>Add</Button>
            <Button type="button" variant="ghost" size="sm" onClick={close}>Cancel</Button>
          </div>
        </form>
      )}
      {problem && !open && <Failed text={problem} />}
      <p className="text-sm text-muted-foreground">
        {list.data?.keychain === false
          ? "This computer has no Keychain, so values are kept in ~/.gyoza/vault.json, which only you can read."
          : "Values are kept in the macOS Keychain. Gyoza replaces them with their name in chats, notes and notifications."}
      </p>
    </Section>
  )
}
