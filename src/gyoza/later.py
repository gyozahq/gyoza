"""Send at reset: a message or ticket held while its plan is at its limit, started on its own once
the plan resets. The minute loop calls `due`; each item starts once and its output goes to a log."""

from __future__ import annotations

import fcntl
import json
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

FILE = Path.home() / ".gyoza" / "later.json"
LOGS = Path.home() / ".gyoza" / "later"
KINDS = ("chat", "ticket")
TOOLS = ("claude", "codex", "grok")


def _load() -> list[dict]:
    try:
        return json.loads(FILE.read_text())
    except (OSError, ValueError):
        return []


@contextmanager
def _change():
    """Gives the list to edit and saves it after, one process at a time."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        items = _load()
        yield items
        tmp = FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(items, indent=1))
        tmp.replace(FILE)


def items() -> list[dict]:
    """What waits, oldest first."""
    return _load()


def add(kind: str, tool: str, folder: str = "", text: str = "", resume: str = "", model: str = "", effort: str = "",
        access: str = "", attach: list[str] | None = None, ticket: str = "") -> dict:
    """Holds one message (`chat`, in `folder`, continuing `resume` if set) or one ticket run until `tool`'s
    plan resets. The reset time is the one Gyoza saw when the limit was hit."""
    from . import chat, tickets

    if kind not in KINDS or tool not in TOOLS:
        raise ValueError(f"kind is {' or '.join(KINDS)}, tool is one of {', '.join(TOOLS)}")
    if kind == "chat" and not (folder and text):
        raise ValueError("A message needs a folder and its text")
    if kind == "ticket":
        t = tickets._find(tickets._load(), ticket)
        ticket, folder, text = t["id"], t["project"], text or t["title"]
    access = access or ("inherit" if kind == "chat" and tool == "claude" else "edit")
    if access not in ("plan", "ask", "edit", "full") and not (kind == "chat" and access == "inherit"):
        raise ValueError("access is inherit (chat only), plan, ask, edit or full")
    held = chat.limits().get(tool) or {}
    item = {"id": uuid.uuid4().hex[:8], "kind": kind, "tool": tool, "folder": str(Path(folder).expanduser()),
            "text": text, "resume": resume, "model": model, "effort": effort, "access": access,
            "attach": list(attach or []), "ticket": ticket, "resets": held.get("resets", 0), "added": time.time()}
    with _change() as d:
        d.append(item)
    return item


def cancel(item_id: str) -> dict:
    with _change() as d:
        found = next((x for x in d if x["id"] == item_id), None)
        if not found:
            raise ValueError(f"Nothing waits as {item_id}.")
        d.remove(found)
    return {"cancelled": item_id}


def command(item: dict) -> list[str]:
    """The `gyoza` command that sends a held item."""
    base = [sys.executable, "-m", "gyoza.cli"]
    if item["kind"] == "ticket":
        return [*base, "tickets", "run", item["ticket"], item["tool"], "--access", item["access"],
                *(["--model", item["model"]] if item["model"] else [])]
    out = [*base, "chat", "--scheduled", "--access", item["access"]]
    for flag in ("resume", "model", "effort"):
        if item.get(flag):
            out += [f"--{flag}", item[flag]]
    for path in item.get("attach") or []:
        out += ["--attach", path]
    return [*out, "--", item["tool"], item["folder"], item["text"]]


def _start(item: dict) -> None:
    LOGS.mkdir(parents=True, exist_ok=True)
    with (LOGS / f"{item['id']}.log").open("a") as log:
        subprocess.Popen(command(item), stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)


def due(now: float | None = None, start=_start) -> list[dict]:
    """Starts every held item whose plan is no longer at its limit. Each leaves the list before it starts,
    so two loops never send it twice. One without a known reset waits until the limit clears."""
    from . import chat

    now = time.time() if now is None else now
    if not _load():
        return []
    held = chat.limits(now)
    with _change() as d:
        ready = [x for x in d if x["tool"] not in held and (not x.get("resets") or x["resets"] <= now)]
        d[:] = [x for x in d if x not in ready]
    for item in ready:
        start(item)
    return ready
