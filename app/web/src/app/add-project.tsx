import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useNavigate } from "react-router"

import { projectPath } from "@/app/data"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { gyoza } from "@/lib/gyoza"

/** Adds a project: a folder on this Mac, or a GitHub repo to copy here. */
export function AddProject({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded?: (path: string) => void }) {
  const queries = useQueryClient()
  const navigate = useNavigate()
  const [where, setWhere] = useState("")
  const add = useMutation({
    mutationFn: () => gyoza.addProject(where.trim()),
    onSuccess: async ({ path }) => {
      await queries.invalidateQueries({ queryKey: ["projects"] })
      onOpenChange(false)
      setWhere("")
      if (onAdded) onAdded(path)
      else navigate(projectPath(path))
    },
  })
  const choose = () => gyoza.pickFolder().then((folder) => folder && setWhere(folder)).catch(() => {})

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) add.reset(); onOpenChange(next) }}>
      <DialogContent>
        <form className="contents" onSubmit={(e) => { e.preventDefault(); if (where.trim() && !add.isPending) add.mutate() }}>
          <DialogHeader>
            <DialogTitle>Add a project</DialogTitle>
            <DialogDescription>A folder on this Mac, or a GitHub repo to copy here.</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input autoFocus aria-label="Folder or GitHub link" placeholder="~/Projects/app or a GitHub link" value={where} onChange={(e) => setWhere(e.target.value)} />
            {gyoza.canPickFolder() && <Button type="button" variant="outline" onClick={choose}>Choose…</Button>}
          </div>
          {add.isError && <p className="text-sm text-destructive">Could not open that. Check the folder path or the link.</p>}
          <DialogFooter><Button type="submit" disabled={!where.trim() || add.isPending}>{add.isPending ? "Adding…" : "Add"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
