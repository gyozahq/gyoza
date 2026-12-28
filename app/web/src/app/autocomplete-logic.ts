export type PickItem = { path: string; dir?: boolean; label?: string }

/** The `@query` or `/query` under the caret, if the trigger starts a word. */
export function triggerAt(text: string, caret: number, mark: string, atStart = false) {
  const left = text.slice(0, caret)
  if (atStart) {
    if (!left.startsWith(mark) || /\s/.test(left)) return null
    return { start: 0, query: left.slice(mark.length) }
  }
  const m = left.match(new RegExp(`(?:^|[\\s])\\${mark}([^\\s]*)$`))
  if (!m) return null
  return { start: caret - m[1].length - 1, query: m[1] }
}

/** Lower is a better match. Null means the path does not match. */
export function matchPath(path: string, query: string) {
  if (!query) return 0
  const p = path.toLowerCase(), q = query.toLowerCase()
  const base = p.slice(p.lastIndexOf("/") + 1)
  if (base === q) return 0
  if (base.startsWith(q)) return 1
  if (base.includes(q)) return 2
  if (p.includes(q)) return 3
  let i = 0
  for (const c of base) if (i < q.length && c === q[i]) i++
  return i === q.length ? 4 : null
}

export function rankItems(items: PickItem[], query: string, limit = 40) {
  const ranked = items
    .map((it) => ({ it, s: matchPath(it.path, query) }))
    .filter((x): x is { it: PickItem; s: number } => x.s !== null)
  const close = ranked.some((x) => x.s < 4) ? ranked.filter((x) => x.s < 4) : ranked
  return close
    .sort((a, b) => a.s - b.s || a.it.path.length - b.it.path.length || a.it.path.localeCompare(b.it.path))
    .slice(0, limit)
    .map((x) => x.it)
}
