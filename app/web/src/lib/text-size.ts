/** Text size is the root font size, so everything measured in rem follows it. Kept on this computer. */
const KEY = "text-size"
const DEFAULT = 16

export const TEXT_SIZES = [
  { value: "14", label: "Small" }, { value: "16", label: "Default" },
  { value: "18", label: "Large" }, { value: "20", label: "Largest" },
]

export function textSize() {
  const saved = localStorage.getItem(KEY)
  return TEXT_SIZES.some((s) => s.value === saved) ? Number(saved) : DEFAULT
}

export function applyTextSize() {
  document.documentElement.style.fontSize = `${(textSize() / DEFAULT) * 100}%`
}

export function setTextSize(size: number) {
  if (size === DEFAULT) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, String(size))
  applyTextSize()
  dispatchEvent(new Event(KEY))
}

/** One size up or down, stopping at either end. */
export function stepTextSize(by: 1 | -1) {
  const at = TEXT_SIZES.findIndex((s) => Number(s.value) === textSize())
  const next = TEXT_SIZES[at + by]
  if (next) setTextSize(Number(next.value))
}

export const resetTextSize = () => setTextSize(DEFAULT)

export function watchTextSize(changed: () => void) {
  addEventListener(KEY, changed)
  return () => removeEventListener(KEY, changed)
}
