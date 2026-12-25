#!/usr/bin/env python3
"""Time `gyoza view projects`, `view live` and `view chat` on a synthetic home of 240 chats."""

from __future__ import annotations

import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
N_CLAUDE, N_CODEX, N_PROJECTS, BIG = 180, 60, 8, 8


def write(path: Path, records: list[dict], live: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(r) + "\n" for r in records))
    if not live:
        old = time.time() - 3600
        os.utime(path, (old, old))


def make_home(home: Path) -> list[Path]:
    projects = []
    for i in range(N_PROJECTS):
        folder = home / "work" / f"proj{i}"
        folder.mkdir(parents=True)
        projects.append(folder)
    chats = []
    for i in range(N_CLAUDE):
        cwd = str(projects[i % N_PROJECTS])
        slug = "-" + cwd.replace("/", "-")
        path = home / ".claude" / "projects" / slug / f"chat-{i:03d}.jsonl"
        lines = 2500 if i < BIG else 40
        recs = [{"type": "user", "cwd": cwd, "message": {"content": f"fix item {i}"}}]
        recs += [{"type": "assistant", "message": {"content": [{"type": "text", "text": f"step {n}"}]}} for n in range(lines - 2)]
        recs.append({"type": "result", "subtype": "success"})
        write(path, recs, live=i < 3)
        chats.append(path)
    for i in range(N_CODEX):
        cwd = str(projects[i % N_PROJECTS])
        path = home / ".codex" / "sessions" / "2026" / "12" / "20" / f"rollout-{i:03d}.jsonl"
        recs = [{"type": "session_meta", "payload": {"cwd": cwd}},
                {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"text": f"add item {i}"}]}}]
        recs += [{"type": "response_item", "payload": {"type": "message", "role": "assistant", "content": [{"text": f"step {n}"}]}}
                 for n in range(38)]
        recs.append({"type": "event_msg", "payload": {"type": "task_complete"}})
        write(path, recs, live=i < 2)
        chats.append(path)
    (home / ".gyoza").mkdir(exist_ok=True)
    return chats


def timed(env: dict, args: list[str], n: int) -> list[float]:
    out = []
    cmd = [sys.executable, "-m", "gyoza.cli", *args]
    for _ in range(n):
        t0 = time.perf_counter()
        r = subprocess.run(cmd, env=env, capture_output=True, text=True)
        out.append((time.perf_counter() - t0) * 1000)
        if r.returncode:
            raise SystemExit(r.stderr or r.stdout)
    return out


def show(name: str, times: list[float]) -> None:
    print(f"{name}: median={statistics.median(times):.1f}ms min={min(times):.1f}ms max={max(times):.1f}ms n={len(times)}")


def main() -> None:
    home = Path(tempfile.mkdtemp(prefix="gyoza-bench-"))
    chats = make_home(home)
    env = {**os.environ, "HOME": str(home), "PYTHONPATH": str(ROOT / "src")}
    env.pop("CODEX_HOME", None)
    print(f"chats={len(chats)}")
    show("view projects (first)", timed(env, ["view", "projects"], 1))
    show("view projects", timed(env, ["view", "projects"], 7))
    show("view live", timed(env, ["view", "live"], 7))
    show("view chat", timed(env, ["view", "chat", f"claude:{chats[BIG]}"], 5))


if __name__ == "__main__":
    main()
