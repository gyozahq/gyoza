# Set up Gyoza (instructions for an AI agent)

You are setting up Gyoza on this person's machine. Do what you can yourself and ask the person only for what you cannot do. Keep your messages short. Nothing here needs a new account.

Gyoza runs from a clone and opens in the browser. The Mac app download is coming.

## 1. Check what is installed

You need `git`, `uv` and Node 22 or newer. A new Mac has none of the last two, and may not have `git`. Install what is missing, and tell the person what you are installing:

- **git:** run `xcode-select --install`. Ask the person to press **Install** in the window that opens, and tell them it takes several minutes.
- **uv:** `curl -LsSf https://astral.sh/uv/install.sh | sh`
- **Node**, into the home folder with no password:

```bash
mkdir -p ~/.local/node
file=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o "node-v[0-9.]*-$(uname -s | tr A-Z a-z)-$(uname -m | sed "s/x86_64/x64/;s/aarch64/arm64/").tar.gz")
curl -fsSL "https://nodejs.org/dist/latest-v22.x/$file" | tar -xz --strip-components=1 -C ~/.local/node
```

Note which agents exist: `claude`, `codex`, `grok`. None is needed yet.

## 2. Start Gyoza

The first run downloads packages and can take a few minutes. Say so.

```bash
export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$PATH"
git clone https://github.com/gyozahq/gyoza && cd gyoza   # skip if already cloned
uv sync
npm --prefix app/web ci && npm --prefix app/web run build
mkdir -p ~/.gyoza && (umask 077; nohup uv run gyoza web > ~/.gyoza/web.log 2>&1 &)
sleep 5; cat ~/.gyoza/web.log
```

`gyoza web` opens the screens in the browser and keeps running after you finish. Give the person the link in the log, and tell them that after a restart of the Mac they can ask you to start Gyoza again.

## 3. Connect a plan

A new person opens on **Get started**, which lists the agents found and walks through a project and a starter task. The person presses **Sign in** (or **Install** first) for Claude Code, Codex or Grok Build, and signs in on that company's page. Never ask for their login. If a plan is already signed in, there is nothing to do.

## 4. Add a project

They click the plus next to **Projects** and give a folder on this computer or a GitHub link. You can also run `uv run gyoza project add <folder>`.

## 5. Send a message

Adding a folder in the app opens its project page. If you added it from the terminal, have them refresh the browser and click the folder under **Projects**.

On that page, they type "What does this project do?" in the **Start a chat in …** box and press **Enter**. Setup is done when an answer comes back.

## 6. Learning (only if they want it)

On **Learning**, they press **Turn on learning**. It needs Claude Code or Codex, uses some of that plan's limit, and keeps what it learns on this computer. If they would rather keep it in their own LangSmith account, they open **Keep it in LangSmith instead** and type their key there themselves.

To turn it on from the terminal instead:

```bash
uv run gyoza setup --local --nightly
uv run gyoza status
```
