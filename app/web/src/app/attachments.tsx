import { usePaneFocus } from "@/app/pane-focus"
import { useQuery } from "@tanstack/react-query"
import { FileIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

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

/** Any picture the browser can read, as the base64 of a PNG. */
async function png(file: File) {
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement("canvas")
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0)
  return canvas.toDataURL("image/png").split(",")[1]
}

/** Attaching by button, drop and paste. `add` gets the paths of the files. */
export function useAttach(add: (paths: string[]) => void) {
  const [saving, setSaving] = useState(0)
  const [problem, setProblem] = useState("")
  const input = useRef<HTMLInputElement>(null)

  // Pasted and browser files have no path, so only images can be taken: each is saved first.
  const save = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"))
    setProblem(images.length < files.length ? "Only images can be added this way." : "")
    setSaving((n) => n + 1)
    try {
      for (const image of images) add([await gyoza.saveImage(await png(image))])
    } catch {
      setProblem("Could not add the image.")
    }
    setSaving((n) => n - 1)
  }

  const active = usePaneFocus()
  const latest = useRef({ add, save })
  useEffect(() => {
    latest.current = { add, save }
  })
  useEffect(() => {
    if (!active) return
    const off = gyoza.onDrop((paths) => latest.current.add(paths))
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      void latest.current.save([...e.dataTransfer.files])
    }
    window.addEventListener("dragover", over)
    window.addEventListener("drop", drop)
    return () => {
      off()
      window.removeEventListener("dragover", over)
      window.removeEventListener("drop", drop)
    }
  }, [active])

  return {
    saving: saving > 0,
    problem,
    pick: () => {
      const picked = gyoza.pickFiles()
      if (picked) picked.then(add, () => setProblem("Could not open the file picker."))
      else input.current?.click()
    },
    paste: (e: React.ClipboardEvent) => {
      const files = [...e.clipboardData.files]
      if (!files.some((f) => f.type.startsWith("image/")) || e.clipboardData.getData("text/plain")) return
      e.preventDefault()
      void save(files)
    },
    input: (
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => {
        void save([...(e.target.files ?? [])])
        e.target.value = ""
      }} />
    ),
  }
}
