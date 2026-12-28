"""The first-run page's state, kept with the install so every browser sees the same steps."""

from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path

FILE = Path.home() / ".gyoza" / "start.json"


def _read() -> dict:
    try:
        data = json.loads(FILE.read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _used() -> bool:
    """Whether this install already has review tickets or pull request watches."""
    from . import local, tickets

    try:
        if tickets.all_tickets():
            return True
    except (OSError, ValueError, SystemExit):
        pass
    try:
        return any(isinstance(m, dict) and ("pr" in m or "ci" in m) for m in local.marks(internal=True).values())
    except (OSError, ValueError):
        return False


def state() -> dict:
    saved = _read()
    return {"seen": bool(saved.get("seen")) or _used(), "skipped": bool(saved.get("skipped"))}


def mark(key: str) -> dict:
    if key not in ("seen", "skipped"):
        raise ValueError("key is seen or skipped")
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        saved = _read()
        saved[key] = True
        tmp = FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(saved))
        os.replace(tmp, FILE)
    return state()
