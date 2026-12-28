# Set up Gyoza (instructions for an AI agent)

You are setting up Gyoza on this person's machine. Do every step yourself. Ask the person only for what you cannot get. Keep your messages short.

## 1. Check what is installed

Run `python3 --version` (3.12 or newer) and `uv --version`. If uv is missing:
`curl -LsSf https://astral.sh/uv/install.sh | sh`. Note which agents exist: `claude`, `codex`, `opencode`.

## 2. Install Gyoza

```bash
uv tool install git+https://github.com/gyozahq/gyoza
```

If the person already cloned the repo, run `uv sync` in the clone instead and use `uv run gyoza` wherever this file says `gyoza`.

## 3. Ask the person one question

"Should what Gyoza learns stay on this computer, or be kept in your LangSmith account so it works across your machines?" On this computer needs nothing else from them: run `gyoza setup --local --nightly` and go to step 5.

For LangSmith, ask in one short message:

1. Their work email. It is stored only as an anonymous label.
2. A LangSmith API key: smith.langchain.com, then Settings, then API Keys, then Create API Key. The free plan works. If they sign in at a regional address (for example `eu.smith.langchain.com`), note it.

Never print the key back, never write it into a file in a repo, and never put it in a URL.

## 4. Connect everything

```bash
LANGSMITH_API_KEY='<key>' gyoza setup --email '<email>' --nightly \
  [--endpoint https://eu.api.smith.langchain.com]
```

Add `--endpoint` only for a regional address: the sign-in address with `api.` in front.

This connects Claude Code, Codex and OpenCode (the knowledge factory's tools, and tracing with LangSmith), and schedules two jobs:
- every night: `gyoza run`, which tests and keeps the day's lessons;
- `gyoza watch` learns from today's chats every 15 minutes. A separate job checks for due agents every minute and at login on macOS. Both work with the app closed.

## 5. Check it worked

Every one must succeed before you report back.

```bash
gyoza status                                  # lists the person's scopes; "none" is fine on day one
claude mcp list | grep knowledge-factory      # if Claude Code is installed: shows Connected
codex mcp list | grep knowledge-factory       # if Codex is installed
launchctl list | grep dev.gyoza.daytime       # macOS: the 15-minute job is loaded
```

Then tell the person:

- Setup is done. Lessons are written the same day, and the night run tests them.
- With LangSmith, if Codex is installed, they type `/hooks` in Codex once and trust the LangSmith hook. You cannot do that for them.
- With LangSmith, to start from past work: `gyoza import claude --days 14 --send` (or `codex`), then `gyoza run`.
- To make a persistent agent, ask you, or run `gyoza agent new <name> --goal "..." --every 180`.
- The Mac app: `cd app/src-tauri && npx @tauri-apps/cli@2 build` in a clone.

## If something fails

- Setup printed "(failed: ...)" for one agent: run the printed command yourself and read its error. A missing agent is skipped.
- `gyoza status` says the key was refused: the address is wrong. Redo step 4 with the right `--endpoint`.
- The 15-minute job's output is in `~/.gyoza/daytime.log`.
