# Set up Gyoza (instructions for an AI agent)

You are setting up Gyoza on this person's machine. Do what you can yourself and ask the person only for what you cannot do. Keep your messages short. Nothing here needs a new account.

Gyoza runs from a clone and opens in the browser. The Mac app download is coming.

## 1. Check what is installed

You need `git`, [uv](https://docs.astral.sh/uv/) and Node 22. Note which agents exist: `claude`, `codex`, `grok`.

## 2. Start Gyoza

```bash
git clone https://github.com/gyozahq/gyoza && cd gyoza   # skip if already cloned
uv sync
npm --prefix app/web ci && npm --prefix app/web run build
uv run gyoza web
```

`gyoza web` opens the screens in the browser and runs until stopped, so leave it running.

## 3. Connect a plan

With no plan connected, Gyoza opens on **Connect a plan to start**. The person presses **Sign in** (or **Install** first) for Claude Code, Codex or Grok Build, and signs in on that company's page. Never ask for their login. If a plan is already signed in, there is nothing to do.

## 4. Add a project

They click the plus next to **Projects** and give a folder on this computer or a GitHub link. You can also run `uv run gyoza project add <folder>`.

## 5. Send a message

They type in **New chat**. Setup is done when an answer comes back.

## 6. Learning (only if they want it)

On **Learning**, they press **Turn on learning**. It needs Claude Code or Codex, uses some of that plan's limit, and keeps what it learns on this computer. If they would rather keep it in their own LangSmith account, they open **Keep it in LangSmith instead** and type their key there themselves.

To turn it on from the terminal instead:

```bash
uv run gyoza setup --local --nightly
uv run gyoza status
```
