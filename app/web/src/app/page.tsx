import { cn } from "@/lib/utils"
import { ItemGroup } from "@/components/ui/item"

/** A page: a title, an optional action beside it, and sections in one readable column. */
export function Page({ title, about, action, wide, children }: { title: string; about?: string; action?: React.ReactNode; wide?: boolean; children: React.ReactNode }) {
  return (
    <div data-page="" className="h-full overflow-y-auto px-6 scrollbar-thin">
      <div className="h-8 max-md:hidden" data-tauri-drag-region />
      <div className={cn("mx-auto flex w-full flex-col gap-8 pt-8 pb-28 max-md:pt-2", wide ? "max-w-6xl" : "max-w-3xl")}>
        <header className="flex items-start justify-between gap-6 max-md:flex-wrap max-md:gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            {about && <p className="text-sm text-muted-foreground">{about}</p>}
          </div>
          {action}
        </header>
        {children}
      </div>
    </div>
  )
}

export function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex min-h-7 items-center justify-between max-md:flex-wrap max-md:gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** Rows in one bordered list. Put `Item size="sm" className="rounded-none"` inside. */
export function Rows({ className, ...props }: React.ComponentProps<typeof ItemGroup>) {
  return <ItemGroup className={cn("gap-0! divide-y [&>*:not(:last-child)]:border-b-border! overflow-hidden rounded-2xl glass-card", className)} {...props} />
}
