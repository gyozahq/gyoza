"""Run a project's own commands (tests, dev server, builds) and stream their output to the app."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path


def scripts(folder: str) -> list[dict]:
    """The commands a project already defines: package.json scripts, Makefile targets, pytest, cargo."""
    f = Path(folder).expanduser()
    if not f.is_dir():
        raise ValueError(f"no such folder: {folder}")
    found: list[dict] = []
    pkg = f / "package.json"
    if pkg.exists():
        pm = next((m for lock, m in (("pnpm-lock.yaml", "pnpm"), ("bun.lock", "bun"), ("bun.lockb", "bun"), ("yarn.lock", "yarn"))
                   if (f / lock).exists()), "npm")
        try:
            names = json.loads(pkg.read_text()).get("scripts", {})
        except (ValueError, OSError):
            names = {}
        found += [{"name": n, "cmd": f"{pm} run {n}"} for n in names]
    mk = f / "Makefile"
    if mk.exists():
        targets = re.findall(r"^([A-Za-z][\w-]*):(?!=)", mk.read_text(errors="ignore"), re.M)
        found += [{"name": f"make {t}", "cmd": f"make {t}"} for t in dict.fromkeys(targets)]
    if (f / "pyproject.toml").exists() or (f / "tests").is_dir() and any((f / "tests").glob("test_*.py")):
        found.append({"name": "pytest", "cmd": ".venv/bin/python -m pytest -q" if (f / ".venv").exists() else "python3 -m pytest -q"})
    if (f / "Cargo.toml").exists():
        found += [{"name": "cargo test", "cmd": "cargo test"}, {"name": "cargo run", "cmd": "cargo run"}]
    return found


def _forward(feed, to) -> None:
    """Types the code from each `{"code": ...}` line the app sends into the running command."""
    with open(feed.fileno(), "rb", buffering=0, closefd=False) as lines:
        for line in lines:
            try:
                to.write(str(json.loads(line)["code"]).strip() + "\n")
                to.flush()
            except (ValueError, KeyError, TypeError):
                continue
            except OSError:
                return


def run(folder: str, cmd: str, out=sys.stdout, env: dict | None = None, feed=None, watch=None, status: bool = False) -> int:
    """Runs one shell command in the folder, printing each output line as an event, then how it ended.
    Stopping this process stops the command and anything it started. `feed` carries the app's replies to it.
    `watch` may edit each event and return another event to send after it. With `status`, returns the command's code."""
    t0 = time.time()

    def emit(e):
        extra = watch(e) if watch else None
        out.write(json.dumps(e) + "\n")
        if extra:
            out.write(json.dumps(extra) + "\n")
        out.flush()
    if not Path(folder).expanduser().is_dir():
        emit({"t": "out", "text": f"no such folder: {folder}"})
        emit({"t": "done", "code": 1, "ms": 0})
        return 1 if status else 0
    shell = os.environ.get("SHELL") or ("/bin/zsh" if sys.platform == "darwin" else "/bin/sh")
    p = subprocess.Popen([shell, "-c", cmd], cwd=Path(folder).expanduser(), stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, stdin=subprocess.PIPE if feed else subprocess.DEVNULL, text=True, bufsize=1, start_new_session=True,
                         env={**(env or os.environ), "FORCE_COLOR": "0", "NO_COLOR": "1"})
    stop = lambda *_: os.killpg(p.pid, signal.SIGTERM)  # noqa: E731
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    if feed:
        threading.Thread(target=_forward, args=(feed, p.stdin), daemon=True).start()
    for line in p.stdout:
        emit({"t": "out", "text": line.rstrip("\n")})
    code = p.wait()
    emit({"t": "done", "code": code, "ms": int((time.time() - t0) * 1000)})
    return code if status else 0
