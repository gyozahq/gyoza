"""Chat with Claude Code or Codex in a project folder, on the person's own plan.

Each message runs the real CLI, so the chat is saved where that tool always saves it, the knowledge
factory reads it like any other chat, and the folder's instruction files give the agent what Gyoza knows.
Prints one JSON event per line while the agent works:
  {"t": "session", "id"}  {"t": "text", "text"}  {"t": "tool", "name", "input"}  {"t": "output", "text"}
  {"t": "done", "ok", "ms", "tokens": {...}, "value_usd", "chat"}  {"t": "error", "text"}
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

from knowledge_factory import importer

from .local import trim

SHORT = 600  # characters of an error message shown live


def _env() -> dict:
    """This process's environment with the person's login-shell PATH, since an app opened from the Dock
    starts with a bare PATH that does not find claude or codex."""
    env = dict(os.environ)
    try:
        path = subprocess.run([os.environ.get("SHELL", "/bin/zsh"), "-lc", "printf %s \"$PATH\""], capture_output=True,
                              text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        path = ""
    home = Path.home()
    usual = [home / ".local/bin", Path("/opt/homebrew/bin"), Path("/usr/local/bin"), home / ".npm-global/bin", home / ".bun/bin"]
    env["PATH"] = os.pathsep.join([path, *map(str, usual), env.get("PATH", "")])
    return env


def _short(v) -> str:
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= SHORT else s[:SHORT] + " …"


def command(tool: str, folder: str, text: str, resume: str = "") -> list[str]:
    """The CLI call for one message. Edits inside the folder are allowed; nothing asks for approval mid-run."""
    if tool == "codex":
        head = ["codex", "exec", "--json", "--skip-git-repo-check", "-s", "workspace-write", "-C", folder]
        return head + (["resume", resume, text] if resume else [text])
    return ["claude", "-p", text, "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits"] + (
        ["--resume", resume] if resume else [])


def _claude(d: dict):
    t = d.get("type")
    if t == "system" and d.get("subtype") == "init":
        yield {"t": "session", "id": d.get("session_id", "")}
    elif t in ("assistant", "user"):
        for b in (d.get("message") or {}).get("content") or []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and t == "assistant" and b.get("text", "").strip():
                yield {"t": "text", "text": b["text"]}
            elif b.get("type") == "tool_use":
                yield {"t": "tool", "name": b.get("name", ""), "input": trim(b.get("input") or {})}
            elif b.get("type") == "tool_result":
                c = b.get("content")
                yield {"t": "output", "text": trim(importer._text(c) if not isinstance(c, str) else c), "error": bool(b.get("is_error"))}
    elif t == "result":
        u = d.get("usage") or {}
        yield {"t": "done", "ok": d.get("subtype") == "success", "ms": d.get("duration_ms", 0),
               "tokens": {"in": u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0),
                          "out": u.get("output_tokens", 0), "cached": u.get("cache_read_input_tokens", 0)},
               "value_usd": round(d.get("total_cost_usd") or 0, 4)}


def _codex(d: dict):
    t, it = d.get("type"), d.get("item") or {}
    kind = it.get("type")
    if t == "thread.started":
        yield {"t": "session", "id": d.get("thread_id", "")}
    elif t == "item.started" and kind == "command_execution":
        yield {"t": "tool", "name": "shell", "input": {"command": trim(it.get("command", ""))}}
    elif t == "item.completed" and kind == "command_execution":
        yield {"t": "output", "text": trim(it.get("aggregated_output", "") or f"exit {it.get('exit_code', '')}"),
               "error": it.get("exit_code") not in (0, None)}
    elif t == "item.completed" and kind == "agent_message" and it.get("text", "").strip():
        yield {"t": "text", "text": it["text"]}
    elif t == "item.completed" and kind in ("file_change", "mcp_tool_call", "web_search"):
        yield {"t": "tool", "name": kind.replace("_", " "), "input": trim({k: v for k, v in it.items() if k not in ("id", "type")})}
    elif t == "turn.completed":
        u = d.get("usage") or {}
        yield {"t": "done", "ok": True, "tokens": {"in": u.get("input_tokens", 0), "out": u.get("output_tokens", 0),
                                                   "cached": u.get("cached_input_tokens", 0)}, "value_usd": None}
    elif t in ("turn.failed", "error"):
        yield {"t": "error", "text": _short(d.get("error") or d.get("message") or d)}


def saved(tool: str, session: str) -> str:
    """The chat id the app opens once the message is done: where the CLI saved this session."""
    if not session:
        return ""
    hits = (list(importer.CODEX_ROOT.glob(f"*/*/*/*{session}.jsonl")) if tool == "codex"
            else list(importer.ROOT.glob(f"*/{session}.jsonl")))
    return f"{tool}:{hits[0]}" if hits else ""


def send(tool: str, folder: str, text: str, resume: str = "", out=sys.stdout) -> int:
    """Run one message and print its events as they happen."""
    folder = str(Path(folder).expanduser())
    if not Path(folder).is_dir():
        print(json.dumps({"t": "error", "text": f"no such folder: {folder}"}), file=out, flush=True)
        return 1
    start, session, done = time.time(), resume, None
    env = _env()
    cmd = command(tool, folder, text, resume)
    cmd[0] = shutil.which(cmd[0], path=env["PATH"]) or cmd[0]
    try:
        p = subprocess.Popen(cmd, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, bufsize=1)
    except FileNotFoundError:
        print(json.dumps({"t": "error", "text": f"{tool} is not installed on this Mac"}), file=out, flush=True)
        return 1
    # Stop from the window ends this process; take the agent down with it.
    signal.signal(signal.SIGTERM, lambda *_: (p.terminate(), sys.exit(143)))
    parse = _codex if tool == "codex" else _claude
    for line in p.stdout:
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        for ev in parse(d):
            if ev["t"] == "session":
                session = ev["id"] or session
            if ev["t"] == "done":
                done = ev
                continue
            print(json.dumps(ev, ensure_ascii=False), file=out, flush=True)
    code = p.wait()
    if code and not done:
        err = (p.stderr.read() or "").strip().splitlines()
        print(json.dumps({"t": "error", "text": err[-1] if err else f"{tool} stopped (exit {code})"}), file=out, flush=True)
    done = done or {"t": "done", "ok": code == 0, "tokens": {}, "value_usd": None}
    done.setdefault("ms", int((time.time() - start) * 1000))
    done["chat"] = saved(tool, session)
    print(json.dumps(done, ensure_ascii=False), file=out, flush=True)
    return 0 if code == 0 else 1


def changes(folder: str, limit: int = 400_000) -> dict:
    """What the agent changed in a folder: git's list of changed files and the diff, new files included."""
    f = Path(folder).expanduser()
    git = lambda *a: subprocess.run(["git", "-C", str(f), *a], capture_output=True, text=True, timeout=20)  # noqa: E731
    if git("rev-parse", "--is-inside-work-tree").returncode:
        return {"git": False, "files": [], "diff": ""}
    files = []
    for line in git("status", "--porcelain=v1", "-uall").stdout.splitlines():
        files.append({"status": line[:2].strip() or "?", "path": line[3:]})
    diff = git("diff", "HEAD", "--no-color", "--no-ext-diff").stdout if git("rev-parse", "HEAD").returncode == 0 else ""
    for x in files:  # new files, shown without touching git's index
        if x["status"] == "??" and len(diff) < limit:
            diff += git("diff", "--no-index", "--no-color", "/dev/null", x["path"]).stdout
    return {"git": True, "branch": git("branch", "--show-current").stdout.strip(), "files": files,
            "diff": diff[:limit], "cut": len(diff) > limit}
