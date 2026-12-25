import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { why } from "@/app/knowledge/data"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { gyoza } from "@/lib/gyoza"

/** One sentence to remember. */
export function Add() {
  const [text, setText] = useState("")
  const queries = useQueryClient()
  const add = useMutation({
    mutationFn: gyoza.remember,
    onSuccess: () => { setText(""); void queries.invalidateQueries({ queryKey: ["knowledge"] }) },
  })
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !add.isPending) add.mutate(text.trim()) }}>
      <InputGroup className="h-10 bg-card">
        <InputGroupInput aria-label="Something to remember" placeholder="Tell Gyoza something to remember, in one sentence"
          value={text} onChange={(e) => { setText(e.target.value); add.reset() }} />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="submit" variant="default" size="sm" disabled={!text.trim() || add.isPending}>
            {add.isPending && <Spinner />} Remember
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {add.data && <p className="text-xs text-good" role="status">{add.data.text}</p>}
      {add.isError && <p className="text-xs text-destructive" role="alert" title={why(add.error)}>Could not save it. Try again.</p>}
    </form>
  )
}
