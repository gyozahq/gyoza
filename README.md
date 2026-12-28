<img src="docs/banner.png" alt="gyoza" width="100%">

# Gyoza

Gyoza is a control plane for the coding agents you already pay for: Claude Code, Codex and Grok Build. Use it from your Mac, your phone or an always-on computer of your own. It keeps your threads and tickets by project, turns your corrections into memory, shares knowledge and chats with your team through a private git repo, and runs persistent agents and automations. Personal agents such as Grok Bot and Muse share history with your coding agents.

Gyoza runs on your machines and uses your plans. It resells nothing and sends no telemetry.

![Gyoza's New chat screen](docs/app.png)

## Set it up

Paste this into Claude Code or Codex:

```
Set up Gyoza for me. Clone https://github.com/gyozahq/gyoza and follow SETUP.md in it.
```

It clones the repo, builds the screens and opens Gyoza in your browser.

## Mac app

Download the Mac app from the [latest release](https://github.com/gyozahq/gyoza/releases/latest): `Gyoza-mac-arm.dmg` for Apple silicon, `Gyoza-mac-intel.dmg` for Intel. It is not notarized by Apple yet, so macOS blocks the first open. Open **System Settings**, then **Privacy & Security**, and click **Open Anyway** next to Gyoza.

## Try first

1. Connect a plan if Gyoza asks for one.
2. Click the plus next to **Projects** and add a folder.
3. On the project page that opens, type "What does this project do?" in the **Start a chat in …** box and press **Enter**.
4. Open the project's **To-do** tab, add one small job and press **Start**.

## What's in it

- [Threads and projects](docs/threads-and-projects.mdx): your chats in one place, with changes and CI.
- [Tickets](docs/tickets.mdx) and [the lead](docs/persistent-agents.mdx#project-lead): work runs in its own copy of a repo, and the project's lead reviews and merges it.
- [Needs you](docs/app.mdx#screens): every question, permission prompt and failed run in one list.
- [Pull requests](docs/app.mdx#pull-requests): open and recently merged pull requests from your projects, with review and merge.
- [Automations](docs/persistent-agents.mdx#automations): agents that run on a schedule, when CI fails or from a webhook.
- [Devices and push](docs/devices.mdx): use Gyoza from your phone or another computer, with notifications.
- [Always-on host](docs/host.mdx): keep Gyoza and its agents running on a Linux server or Mac mini.
- [Vault](docs/vault.mdx): secrets your agents get, kept in the Keychain on a Mac and replaced before text is saved or sent.
- [Teams](docs/teams-and-sharing.mdx): share knowledge and chats through a private git repo.
- [Learning](docs/self-improvement.mdx): memory that learns from your corrections, tested and approved before it goes live.
- [Your tools](docs/your-tools.mdx): what Gyoza adds to Claude Code, Codex and Grok Build, and what it leaves alone.

More: [App](docs/app.mdx), [commands](docs/commands.mdx), [code map](docs/code.mdx). MIT licensed.
