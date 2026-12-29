import { useState } from "react"

import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

/** One row of a list: what it is, a grey line under it, and its control on the right. */
export function Row({ title, about, extra, children }: { title: React.ReactNode; about?: React.ReactNode; extra?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <Item size="sm" role="listitem" className="rounded-none">
      <ItemContent className="min-w-0">
        <ItemTitle>{title}</ItemTitle>
        {about && <ItemDescription className="line-clamp-none">{about}</ItemDescription>}
        {extra}
      </ItemContent>
      {children && <ItemActions>{children}</ItemActions>}
    </Item>
  )
}

export const Loading = ({ rows = 3 }: { rows?: number }) => (
  <div className="flex flex-col gap-2">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
)

export function Failed({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-destructive/40 px-3 py-2 text-sm">
      <span>{text}</span>
      {retry && <Button variant="outline" size="sm" onClick={retry}>Try again</Button>}
    </div>
  )
}

export function Pick({ label, value, options, onChange, disabled }: {
  label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean
}) {
  return (
    <Select items={options} value={value} onValueChange={(v) => v !== null && onChange(v)} disabled={disabled}>
      <SelectTrigger size="sm" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} className="w-auto">
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** A button that asks before it does something that can't be taken back. */
export function Confirm({ label, ariaLabel, title, about, onYes }: { label: string; ariaLabel?: string; title: string; about: string; onYes: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" aria-label={ariaLabel ?? label} />}>{label}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{about}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={() => { setOpen(false); onYes() }}>{label}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const copy = async () => {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text)
      else {
        const input = document.createElement("textarea")
        input.value = text
        input.style.position = "fixed"
        input.style.opacity = "0"
        document.body.appendChild(input)
        input.select()
        const ok = document.execCommand("copy")
        input.remove()
        if (!ok) throw new Error("Copy unavailable")
      }
      setCopied(true)
      setFailed(false)
    } catch {
      setCopied(false)
      setFailed(true)
    }
  }
  return (
    <Button variant="outline" size="sm" onClick={() => void copy()}>
      {copied ? "Copied" : failed ? "Select to copy" : "Copy"}
    </Button>
  )
}

export const Command = ({ children }: { children: string }) => (
  <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground select-all">{children}</code>
)
