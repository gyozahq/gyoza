import { createHighlighter, type BundledLanguage, type Highlighter } from "shiki"

const LANG: Record<string, string> = {
  py: "python", pyi: "python", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  ts: "typescript", tsx: "tsx", json: "json", css: "css", html: "html", htm: "html", md: "markdown",
  rs: "rust", go: "go", sh: "bash", bash: "bash", zsh: "bash", toml: "toml", yaml: "yaml", yml: "yaml",
  rb: "ruby", java: "java", kt: "kotlin", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp",
  sql: "sql", xml: "xml", svg: "xml", txt: "text",
}

let ready: Promise<Highlighter> | undefined

const highlighter = () =>
  (ready ??= createHighlighter({
    themes: ["github-light", "github-dark"],
    langs: [...new Set(Object.values(LANG).filter((l) => l !== "text"))],
  }))

export const langOf = (path: string) => LANG[path.split(".").pop()?.toLowerCase() ?? ""] ?? "text"

export type Token = { text: string; color?: string }

/** Tokens for each line of `code`, or plain lines when the language is unknown. */
export async function paint(code: string, path: string, dark: boolean): Promise<Token[][]> {
  const lang = langOf(path)
  if (lang === "text" || !code) return code.split("\n").map((text) => [{ text }])
  try {
    const h = await highlighter()
    return h.codeToTokens(code, { lang: lang as BundledLanguage, theme: dark ? "github-dark" : "github-light" }).tokens.map((line) =>
      line.map((t) => ({ text: t.content, color: t.color })),
    )
  } catch {
    return code.split("\n").map((text) => [{ text }])
  }
}
