/** Personal agents that run in their maker's cloud. Each joins Gyoza through its own link and key. */
export const CLOUD = [
  { name: "grok", label: "Grok Bot",
    about: "xAI's personal agent, on its own cloud computer. It is not Grok Build: signing in to Grok Build does not connect it.",
    join: "In Grok Bot's desktop app: Connect apps, Add a custom connector, type Remote HTTPS. Give it a name you will remember, paste the server address, then under HTTP headers add Authorization with the value below. Later, ask Grok Bot to use that connector by the name you gave it.",
    header: true,
    wake: "To let messages wake it: in Grok Bot's desktop app make a routine with a Webhook trigger that says \"Do what the message asks, then answer the way it says\". Paste its address and key here." },
  { name: "muse", label: "Muse",
    about: "Meta's personal agent, on its own cloud computer. It is not a model: a key for a Muse model does not connect it.",
    join: "In a Muse chat, ask whether it can add a custom connector at the server address below using an Authorization header. If Muse offers a secure credential prompt for the header, enter the value there, never in chat. If it doesn't, stop and press Disconnect. Once connected, ask Muse to use the connector by the name you gave it.",
    header: true,
    wake: "" },
]
export const cloudLabel = (name: string) => CLOUD.find((c) => c.name === name)?.label ?? name
