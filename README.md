<img src="docs/banner.png" alt="gyoza" width="100%">

# Gyoza

Your own agents, learning from how you use them.

Gyoza sits between your coding agents (Claude Code, Codex) and a personal agent. It uses the agents and plans you already have, and adds two things:

- **They learn you.** When an agent gets something wrong in your chats, Gyoza writes the lesson, and your agents load it the same day. The night run tests it.
- **They keep working.** A persistent agent holds one goal. On each turn it picks the next tasks and small workers do them on your plan.

Everything runs on your Mac. Your chats and lessons stay in your own accounts.

## Set it up

Paste this into Claude Code or Codex:

```
Set up Gyoza for me. Clone https://github.com/gyozahq/gyoza and follow SETUP.md in it.
```

## What is inside

- `app/`: the Mac app. Agents, Traces, Lessons and Connect. Build it with `cd app/src-tauri && npx @tauri-apps/cli@2 build`.
- `src/gyoza/`: persistent agents and the `gyoza` command. Every other command is the [knowledge factory](https://github.com/gyozahq/knowledge-factory)'s, which does the learning: `gyoza watch`, `gyoza run`, `gyoza sync claude`.

## Use it

| Command | What happens |
|---|---|
| `gyoza agent new repo-watch --goal "..." --every 180` | makes a persistent agent |
| `gyoza agent turn` | gives every agent that is due its turn |
| `gyoza agent turn repo-watch` | runs that agent now |
| `gyoza agent model repo-watch opus` | changes its model (Claude agents use Sonnet unless set) |
| `gyoza watch` | learns from today's chats, the same day |
| `gyoza view lessons` | what your agents have learned |

MIT licensed.
