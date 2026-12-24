# Gyoza app

A small Mac window over the knowledge factory. Four screens:

- **Agents**: your persistent agents, each lead turn and the work its small agents did.
- **Traces**: recent conversations, with the lines where something went wrong highlighted.
- **Lessons**: what has been learned. Untested lessons are in use already. Drop one if it is wrong.
- **Connect**: which plans, keys and schedules this Mac has.

While it is open it runs `kf watch` every 15 minutes and gives each agent its turn when due.

Build it (needs Rust): `cd app/src-tauri && cargo build --release`, then run `target/release/gyoza`.
It finds `kf` through `KF_BIN`, the link `kf setup` makes at `~/.knowledge-factory/kf`, or your PATH.
