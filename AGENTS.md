# Working on Gyoza

Gyoza is a desktop app (Tauri 2 + plain JavaScript, no framework, no build step) over a Python engine.

- `src/gyoza/`: the engine. `cli.py` routes commands (`gyoza view ...`, `gyoza chat ...`, `gyoza git ...`, `gyoza tickets ...`).
  The app only talks to the engine through these commands. `web.py` lists the ones the app may call.
- `app/ui/`: the app. `index.html`, one `app.js` (pages are functions routed by `location.hash`), `style.css`, `settings.css`.
- `app/src-tauri/`: the Rust shell. It runs the engine and streams output; keep logic out of it.

Rules:
- Keep the look: reuse existing classes and colours in `style.css`. No new visual effects. Yellow-green (`--yuzu`) only for the selected item, live state and the main button.
- Small, plain code. Comments say what code does in 1 to 3 lines; no history or dates.
- Tests: `uv run pytest -q tests`, in the main checkout or any copy. They always test the code in the folder you run them from. Extend the existing scenario test instead of adding unit tests.
- Check JavaScript with `node --check app/ui/app.js`.
- Never put personal data, keys or machine paths in code or commits.
