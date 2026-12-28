import { useQuery } from "@tanstack/react-query"
import { FileIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { gyoza } from "@/lib/gyoza"
import { cn } from "@/lib/utils"

const PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i
const nameOf = (path: string) => path.split("/").pop()!

function Preview({ path }: { path: string }) {
  const image = useQuery({ queryKey: ["image", path], queryFn: () => gyoza.image(path), staleTime: Infinity, retry: false })
  if (image.isPending) return <Skeleton className="size-14 rounded-lg" />
  if (!image.data) return <span className="flex size-14 items-center justify-center rounded-lg border"><FileIcon className="size-4" /></span>
  return <img src={image.data.src} alt={nameOf(path)} className="size-14 rounded-lg border object-cover" />
}

/** Attached files: small previews for images, names for the rest. */
export function Attachments({ files, onRemove, className }: { files: string[]; onRemove?: (path: string) => void; className?: string }) {
  if (!files.length) return null
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {files.map((path) => (
        <span key={path} title={path} className="relative flex items-center">
          {PICTURE.test(path) ? <Preview path={path} /> : (
            <span className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs"><FileIcon className="size-3.5" />{nameOf(path)}</span>
          )}
          {onRemove && (
            <Button variant="secondary" size="icon-xs" className="absolute -top-1.5 -right-1.5 rounded-full border" onClick={() => onRemove(path)} aria-label={`Remove ${nameOf(path)}`}>
              <XIcon />
            </Button>
          )}
        </span>
      ))}
    </div>
  )
}
