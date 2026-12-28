import { DndContext, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core"
import { Fragment, useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Link } from "react-router"

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { useIsMobile } from "@/hooks/use-mobile"
import type { Side, Tree } from "@/lib/layout"
import { cn } from "@/lib/utils"

export function Dock({ children }: { children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  return <DndContext sensors={sensors} collisionDetection={pointerWithin}>{children}</DndContext>
}

export function DragLink({ to, ...props }: ComponentProps<typeof Link>) {
  const path = String(to)
  const drag = useDraggable({ id: path, data: { path } })
  return <Link {...props} ref={drag.setNodeRef} to={to} draggable={false} {...drag.listeners} />
}

export function Divisions({ tree, resize }: { tree: Tree; resize: (id: string, sizes: number[]) => void }) {
  const mobile = useIsMobile()
  if (!("kids" in tree)) return <div id={slot(tree.id)} className="h-full" />
  const ids = tree.kids.map((kid) => kid.id)
  // Side by side panes do not fit a phone, so there they stack.
  const beside = tree.dir === "row" && !mobile
  return (
    <ResizablePanelGroup key={ids.join(",") + mobile} orientation={beside ? "horizontal" : "vertical"}
      onLayoutChanged={(layout, meta) => {
        if (meta.isUserInteraction) resize(tree.id, ids.map((id) => layout[id]))
      }}>
      {tree.kids.map((kid, i) => (
        <Fragment key={kid.id}>
          {i > 0 && <ResizableHandle aria-label="Resize panes" />}
          <ResizablePanel id={kid.id} defaultSize={tree.sizes[i] + "%"} minSize={beside ? 220 : 150}>
            <Divisions tree={kid} resize={resize} />
          </ResizablePanel>
        </Fragment>
      ))}
    </ResizablePanelGroup>
  )
}

const slot = (id: string) => "slot-" + id

/** The panels can change parents. Keep each chat and shell mounted in its own portal. */
export function Mount({ id, layout, children }: { id: string; layout: unknown; children: ReactNode }) {
  const [attached, attach] = useState(false)
  const [host] = useState(() => {
    const el = document.createElement("div")
    el.className = "h-full"
    return el
  })
  useLayoutEffect(() => {
    const target = document.getElementById(slot(id))
    if (target && target !== host.parentElement) {
      target.append(host)
      // The portal renders once its host is in the page.
      // oxlint-disable-next-line react/set-state-in-effect
      if (!attached) attach(true)
    }
    if (!target) host.remove()
  }, [id, host, attached, layout])
  useLayoutEffect(() => () => host.remove(), [host])
  return attached ? createPortal(children, host) : null
}

const edges = {
  up: "inset-x-0 top-0 h-1/4", down: "inset-x-0 bottom-0 h-1/4",
  left: "inset-y-1/4 left-0 w-1/2", right: "inset-y-1/4 right-0 w-1/2",
}

export function Edge({ id, side }: { id: string; side: Side }) {
  const drop = useDroppable({ id: id + side, data: { at: id, side } })
  return <div ref={drop.setNodeRef} className={cn("absolute z-20 grid place-items-center border border-border bg-background/70 text-sm", edges[side], drop.isOver && "bg-muted font-medium")}>
    {side === "up" ? "Above" : side === "down" ? "Below" : side === "left" ? "Left" : "Right"}
  </div>
}
