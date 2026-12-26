// How the work area is divided: a tree whose leaves are panes and whose branches sit side by side or stacked.

export type Pane =
  | { id: string; kind: "page"; path: string; folder?: string; tool?: string }
  /** A new half of the screen, waiting to be told what goes in it. `from` is the pane it was cut from. */
  | { id: string; kind: "empty"; folder: string; thread?: string; from?: string }
  | { id: string; kind: "terminal"; folder: string }
  | { id: string; kind: "changes" | "run"; folder: string; thread?: string }
  | { id: string; kind: "file"; folder: string; path?: string }
export type Split = { id: string; dir: "row" | "column"; kids: Tree[]; sizes: number[] }
export type Tree = Pane | Split
export type Side = "left" | "right" | "up" | "down"

const isSplit = (tree: Tree): tree is Split => "kids" in tree
const along = (side: Side) => (side === "left" || side === "right" ? "row" : "column")
const before = (side: Side) => side === "left" || side === "up"

export const panes = (tree: Tree): Pane[] => (isSplit(tree) ? tree.kids.flatMap(panes) : [tree])

/** Sizes as whole shares of 100. */
function share(sizes: number[]) {
  const total = sizes.reduce((a, b) => a + b, 0)
  return sizes.map((s) => (s / total) * 100)
}

/** Puts `pane` on one side of the pane `at`, taking half of its room. */
export function add(tree: Tree, at: string, side: Side, pane: Pane): Tree {
  const dir = along(side)
  if (!isSplit(tree)) {
    if (tree.id !== at) return tree
    return { id: `split:${crypto.randomUUID()}`, dir, kids: before(side) ? [pane, tree] : [tree, pane], sizes: [50, 50] }
  }
  const n = tree.kids.findIndex((k) => k.id === at)
  if (n >= 0 && tree.dir === dir) {
    const half = tree.sizes[n] / 2
    const where = before(side) ? n : n + 1
    return { ...tree, kids: tree.kids.toSpliced(where, 0, pane), sizes: tree.sizes.toSpliced(n, 1, half).toSpliced(where, 0, half) }
  }
  return { ...tree, kids: tree.kids.map((k) => add(k, at, side, pane)) }
}

/** Whether a screen holds more than one plain page, so there is something to come back to. */
export const arranged = (tree: Tree) => isSplit(tree) || tree.kind !== "page"

/**
 * Shows a page on a screen. A pane already on it is picked. Otherwise the page takes the place of the
 * selected chat or empty half. A shell or tool is never replaced: the page goes beside it.
 */
export function open(tree: Tree, selected: string, pane: Extract<Pane, { kind: "page" }>): { tree: Tree; id: string } {
  const all = panes(tree)
  const found = all.find((p) => p.kind === "page" && p.path === pane.path)
  if (found) return { tree, id: found.id }
  const chat = (p: Pane) => p.kind === "page" && p.path.startsWith("/thread/")
  const current = all.find((p) => p.id === selected) ?? all[0]
  const target = current.kind === "empty" || chat(current) ? current
    : all.find(chat) ?? [current, ...all].find((p) => p.kind === "page" || p.kind === "empty")
  return { tree: target ? change(tree, target.id, () => pane) : add(tree, current.id, "right", pane), id: pane.id }
}

/** The tree without one pane, or undefined when nothing is left. */
export function remove(tree: Tree, id: string): Tree | undefined {
  if (!isSplit(tree)) return tree.id === id ? undefined : tree
  const left = tree.kids.flatMap((kid, n) => {
    const next = remove(kid, id)
    return next ? [{ next, size: tree.sizes[n] }] : []
  })
  if (left.length < 2) return left[0]?.next
  const sizes = share(left.map((k) => k.size))
  // A branch left running the same way as this one joins it.
  const joined = left.flatMap(({ next }, n) =>
    isSplit(next) && next.dir === tree.dir
      ? next.kids.map((kid, i) => ({ kid, size: (sizes[n] * next.sizes[i]) / 100 }))
      : [{ kid: next, size: sizes[n] }],
  )
  return { ...tree, kids: joined.map((k) => k.kid), sizes: joined.map((k) => k.size) }
}

export function move(tree: Tree, id: string, at: string, side: Side): Tree {
  const pane = panes(tree).find((p) => p.id === id)
  if (!pane || id === at || !panes(tree).some((p) => p.id === at)) return tree
  return add(remove(tree, id)!, at, side, pane)
}

export function change(tree: Tree, id: string, next: (node: Tree) => Tree): Tree {
  if (tree.id === id) return next(tree)
  return isSplit(tree) ? { ...tree, kids: tree.kids.map((k) => change(k, id, next)) } : tree
}

type Box = { pane: Pane; x: number; y: number; w: number; h: number }
function boxes(tree: Tree, x = 0, y = 0, w = 100, h = 100): Box[] {
  if (!isSplit(tree)) return [{ pane: tree, x, y, w, h }]
  let at = 0
  return tree.kids.flatMap((kid, n) => {
    const s = tree.sizes[n] / 100
    const found = tree.dir === "row" ? boxes(kid, x + at * w, y, s * w, h) : boxes(kid, x, y + at * h, w, s * h)
    at += s
    return found
  })
}

/** The closest pane in one direction from `id`, for moving around by keyboard. */
export function next(tree: Tree, id: string, side: Side): Pane | undefined {
  const all = boxes(tree)
  const here = all.find((b) => b.pane.id === id)
  if (!here) return undefined
  const flat = along(side) === "row"
  const gap = (b: Box) =>
    side === "left" ? here.x - (b.x + b.w) : side === "right" ? b.x - (here.x + here.w)
    : side === "up" ? here.y - (b.y + b.h) : b.y - (here.y + here.h)
  const overlap = (b: Box) => flat
    ? Math.min(here.y + here.h, b.y + b.h) - Math.max(here.y, b.y)
    : Math.min(here.x + here.w, b.x + b.w) - Math.max(here.x, b.x)
  return all.filter((b) => gap(b) > -0.01 && overlap(b) > 0.01).sort((a, b) => gap(a) - gap(b) || overlap(b) - overlap(a))[0]?.pane
}

/** A saved layout read back, or undefined when it is not one. */
export function parse(saved: unknown): Tree | undefined {
  const node = saved as Partial<Split & { kind: string; path: string; folder: string }> | null
  if (!node || typeof node.id !== "string") return undefined
  if (node.kids) {
    if (!Array.isArray(node.kids) || node.kids.length < 2 || !Array.isArray(node.sizes) || node.sizes.length !== node.kids.length) return undefined
    if (node.dir !== "row" && node.dir !== "column") return undefined
    return node.kids.every((k) => parse(k)) && node.sizes.every((s) => Number.isFinite(s) && s > 0) ? (node as Split) : undefined
  }
  if (node.kind === "page") return typeof node.path === "string" && (node.folder === undefined || typeof node.folder === "string") ? (node as Pane) : undefined
  return ["terminal", "changes", "run", "file", "empty"].includes(node.kind ?? "") && typeof node.folder === "string" ? (node as Pane) : undefined
}

/** Web layouts omit shells and reclaim their space. */
export function loadLayout(value: unknown, desktop: boolean) {
  let tree = parse(value)
  if (!desktop && tree) {
    for (const pane of panes(tree)) {
      if (pane.kind === "terminal" && tree) tree = remove(tree, pane.id)
    }
  }
  return tree
}

/** Keep Changes and Run pointed at the same chat when its first turn gets a saved id. */
export function savedChat(tree: Tree, id: string, path: string): Tree {
  if (isSplit(tree)) return { ...tree, kids: tree.kids.map((k) => savedChat(k, id, path)) }
  if (tree.kind === "page" && tree.path === "/thread/" + encodeURIComponent(id)) return { ...tree, path }
  if ("thread" in tree && tree.thread === id) return { ...tree, thread: decodeURIComponent(path.slice(8)) }
  return tree
}
