/** Personal agents that run in their maker's cloud. */
export const CLOUD = [
  { name: "grok", label: "Grok Bot", join: "In Grok Bot: Connect apps, Add a custom connector, Remote HTTPS, then paste the link.",
    wake: "To let messages wake it: in Grok Bot's desktop app make a routine with a Webhook trigger that says \"Do what the message asks, then answer the way it says\". Paste its address and key here." },
  { name: "muse", label: "Muse", join: "In Muse: Settings, Connectors, add a custom one, then paste the link.",
    wake: "" },
]
export const cloudLabel = (name: string) => CLOUD.find((c) => c.name === name)?.label ?? name
