# Gyoza app

A small Mac window over your agents and what they learn. Four screens:

- **Agents**: your persistent agents, each lead turn and the work its small agents did.
- **Traces**: recent conversations, with the lines where something went wrong highlighted.
- **Lessons**: what has been learned. Untested lessons are in use already. Drop one if it is wrong.
- **Connect**: which plans, keys and schedules this Mac has.

While it is open it runs `gyoza watch` every 15 minutes and gives each agent its turn when due.

Download it (no Rust needed): the `.dmg` is on the repo's Releases page. The app is not signed yet, so the first time macOS blocks it: open System Settings, then Privacy & Security, click Open Anyway next to Gyoza, and enter your password.

Build it yourself (needs Rust): `cd app/src-tauri && npx @tauri-apps/cli@2 build`. It makes `Gyoza.app` and a `.dmg` under `target/release/bundle/`.
It finds `gyoza` through `GYOZA_BIN`, the link `gyoza setup` makes at `~/.gyoza/gyoza`, or your PATH.
