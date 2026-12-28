import { ago } from "@/lib/gyoza"

/** How long ago, as words that read well in a sentence. */
export const past = (seconds: number) => (ago(seconds) === "now" ? "just now" : `${ago(seconds)} ago`)
