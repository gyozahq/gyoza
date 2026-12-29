import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { useNavigate } from "react-router"

import { projectPath } from "@/app/data"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { gyoza, type Project } from "@/lib/gyoza"

const sentence = (problem: unknown) => String(problem).replace(/^Error: /, "")

/** Adds a project: a folder on this computer, or a GitHub repo to copy here. */
export function AddProject({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded?: (path: string) => void }) {
  const queries = useQueryClient()
  const navigate = useNavigate()
  const [where, setWhere] = useState("")
  const [problem, setProblem] = useState("")
  const revision = useRef(0)
  const picker = gyoza.canPickFolder()
  const add = useMutation({
    mutationFn: (path: string) => gyoza.addProject(path),
    onSuccess: async ({ path }) => {
      await queries.invalidateQueries({ queryKey: ["projects"] })
      onOpenChange(false)
      setWhere("")
      setProblem("")
      if (onAdded) onAdded(path)
      else navigate(projectPath(path))
    },
  })
  const check = async (value: string, version: number): Promise<boolean> => {
    const trimmed = value.trim()
    if (!trimmed) {
      setProblem("Enter a folder path or a GitHub link.")
      return false
    }
    try {
      const checked = await gyoza.checkProject(trimmed)
      if (version !== revision.current) return false
      if (!checked.ok) {
        setProblem(checked.error || "Use a full folder path on this computer, or a GitHub link.")
        return false
      }
      const added = queries.getQueryData<Project[]>(["projects"]) ?? []
      if (checked.path && added.some((project) => project.path === checked.path)) {
        setProblem("This project is already added.")
        return false
      }
      return true
    } catch (x) {
      if (version !== revision.current) return false
      setProblem(sentence(x))
      return false
    }
  }
  const choose = () => gyoza.pickFolder().then((folder) => { if (folder) { revision.current++; setWhere(folder); setProblem("") } }).catch(() => {})
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (add.isPending) return
    setProblem("")
    const version = ++revision.current
    const value = where.trim()
    if (await check(value, version)) add.mutate(value)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) { revision.current++; add.reset(); setProblem("") } onOpenChange(next) }}>
      <DialogContent>
        <form className="contents" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>Add a project</DialogTitle>
            <DialogDescription>A folder on this computer, or a GitHub repo to copy here.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="add-project-where" className="text-sm font-medium">Folder path or GitHub link</label>
            <div className="flex gap-2">
              <Input id="add-project-where" autoFocus aria-label="Folder or GitHub link"
                aria-invalid={!!problem} aria-describedby={problem ? "add-project-problem" : "add-project-help"}
                placeholder="~/projects/app or a GitHub link" value={where}
                onChange={(e) => { revision.current++; setWhere(e.target.value); if (problem) setProblem("") }}
                onBlur={() => { if (!picker && where.trim()) void check(where, ++revision.current) }} />
              {picker && <Button type="button" variant="outline" onClick={choose}>Choose…</Button>}
            </div>
            <p id="add-project-help" className="text-xs text-muted-foreground">
              {picker ? "Pick a folder on this computer, or type a path or GitHub link." : "Type the full path on this computer (starting with / or ~), or paste a GitHub repo link."}
            </p>
            {problem && <p id="add-project-problem" role="alert" className="text-sm text-destructive">{problem}</p>}
            {add.isError && !problem && <p role="alert" className="text-sm text-destructive">Could not open that. Check the folder path or the link.</p>}
          </div>
          <DialogFooter><Button type="submit" disabled={!where.trim() || add.isPending}>{add.isPending ? "Adding…" : "Add"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
