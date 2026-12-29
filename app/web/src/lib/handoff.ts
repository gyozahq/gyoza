/** Appends a thread summary to what the person already wrote, once, and never replaces it. */
export const withSummary = (question: string, summary: string) =>
  question.includes(summary) ? question : question.trim() ? `${question.trim()}\n\n${summary}` : summary

export type Kept = { text: string; uncertain: boolean; at: number }

const slot = (chat: string, tool: string) => `handoff:${chat}:${tool}`

/** A handoff message sent from a thread to one agent stays on this computer only. Once sent, whether the
 * agent got it is unknown, so it is kept as uncertain until a run is confirmed done or the person discards it. */
export const keepHandoff = (chat: string, tool: string, text: string) => {
  try { localStorage.setItem(slot(chat, tool), JSON.stringify({ text, uncertain: true, at: Date.now() })) } catch {}
}
export const kept = (chat: string, tool: string): Kept | undefined => {
  try {
    const found = JSON.parse(localStorage.getItem(slot(chat, tool)) ?? "")
    return typeof found?.text === "string" ? { text: found.text, uncertain: true, at: Number(found.at) || 0 } : undefined
  } catch { return undefined }
}
export const forget = (chat: string, tool: string) => { try { localStorage.removeItem(slot(chat, tool)) } catch {} }
