import { useEffect, useRef, useState } from "react"

import { usePaneFocus } from "@/app/pane-focus"
import { gyoza } from "@/lib/gyoza"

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
