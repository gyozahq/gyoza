/** Numbers for tokens, cost and the context meter. */

export const tokenCount = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n || 0)}`

export const money = (n: number) => `$${n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(2)}`

/** A context window in the meter's words: 200_000 is 200K, 1_000_000 is 1M. */
export const windowCount = (n: number) =>
  n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`

/** How full the last turn left the model's context window, 0 to 100. */
export const contextPercent = (used: number, window: number) =>
  !window || used <= 0 ? 0 : Math.max(0, Math.min(100, Math.round((100 * used) / window)))

export const contextWords = (used: number, window: number) => `Context ${contextPercent(used, window)}% of ${windowCount(window)}`

/** Above this the meter warns and the thread keeps a checkpoint to continue from. */
export const contextFull = (percent: number) => percent > 85

/** A plain warning above 85%, or empty while there is room. */
export const contextWarning = (percent: number) =>
  contextFull(percent) ? "The context is almost full. Continue from its checkpoint in a new thread." : ""
