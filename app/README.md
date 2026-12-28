# Gyoza app

A small Mac window over your coding agents. The screens are built in `app/web/`: threads and projects, tickets, pull requests, knowledge, memory, persistent agents and settings.

While it is open it runs `gyoza watch` every 15 minutes and gives each agent its turn when due.

Download it (no Rust needed): the `.dmg` is on the repo's Releases page. The app is not signed yet, so the first time macOS blocks it: open System Settings, then Privacy & Security, click Open Anyway next to Gyoza, and enter your password.

Build it yourself (needs Rust): `cd app/src-tauri && npx @tauri-apps/cli@2 build`. It makes `Gyoza.app` and a `.dmg` under `target/release/bundle/`.
It finds `gyoza` through `GYOZA_BIN`, the link `gyoza setup` makes at `~/.gyoza/gyoza`, or your PATH.
