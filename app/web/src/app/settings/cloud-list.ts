/** Personal agents that run in their maker's cloud. Each joins Gyoza through its own link and key. */
export const CLOUD = [
  { name: "grok", label: "Grok Bot",
    about: "xAI's personal agent, on its own cloud computer. It is not Grok Build: signing in to Grok Build does not connect it.",
    join: "In Grok Bot's desktop app: Connect apps, Add a custom connector, type Remote HTTPS. Paste the server address, then under HTTP headers add Authorization with the value below.",
    header: true,
    wake: "To let messages wake it: in Grok Bot's desktop app make a routine with a Webhook trigger that says \"Do what the message asks, then answer the way it says\". Paste its address and key here." },
  { name: "muse", label: "Muse",
    about: "Meta's personal agent, on its own cloud computer. It is not a model: a key for a Muse model does not connect it.",
    join: "In a Muse chat, ask it to add a custom connector named Gyoza at the link below. That chat then holds the key, so disconnect here when you stop using it.",
    header: false,
    wake: "" },
]
export const cloudLabel = (name: string) => CLOUD.find((c) => c.name === name)?.label ?? name
