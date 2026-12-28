# Working on Gyoza

Gyoza is a control plane for the coding agents people already pay for: a desktop app (Tauri 2, screens in React built with Vite) over a Python engine, also served to paired phones.

- `src/gyoza/`: the engine. `cli.py` routes commands (`gyoza view ...`, `gyoza chat ...`, `gyoza git ...`, `gyoza tickets ...`).
  The app talks to the engine through these commands, except tickets and chats. `web.py` lists the ones the app may call.
- `app/web/`: the app's screens (React, `src/app/` holds one file per page or panel, `src/lib/gyoza.ts` calls the engine). Build with `npm --prefix app/web ci && npm --prefix app/web run build`; the app and `gyoza web` serve `app/web/dist`.
- `app/ui/`: the old screens, kept only as a fallback. Don't add to them.
- `app/src-tauri/`: the Rust side. It runs the engine and streams output. The engine is moving here, one module at a time.
  `tickets.rs` and `tickets.py` share one file: change its fields or lock in both.
  `usage.rs` counts tokens and cost from the chat files; its list prices are at the top. Its twin is `usage.py`: change both together.
  `threads.rs` and `images.rs` read chats the way `local.py` and `images.py` do, which the command line still uses: change both together.

Read the code map in `docs/code.mdx` first, then search for the function name instead of reading whole files. Update the map when a function moves.
`gyoza tickets list [folder] --short` reads the queue in one line per open ticket.

Rules:
- Keep the look: reuse the existing components in `app/web/src/components` and colours in `app/web/src/index.css`. No new visual effects. Yellow-green (`--yuzu`) only for the selected item, live state and the main button.
- A change to how the harness behaves updates its page in `docs/` in the same commit. Preview: `npx mint dev` from `docs/` (Node 22.20+, not 25); check links: `npx mint broken-links`.
- Small, plain code. Comments say what code does in 1 to 3 lines; no history or dates.
- Tests: `uv run pytest -q tests`, in the main checkout or any copy. They always test the code in the folder you run them from. Extend the existing scenario test instead of adding unit tests.
- Rust test: `cargo test` in `app/src-tauri` (needs `python3`, and `uv sync` run once in the repo).
- Check the screens with `cd app/web && npx tsc -b && node --test *.test.ts`.
- Never put personal data, keys or machine paths in code or commits.
