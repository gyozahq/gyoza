"""What the app shows about knowledge: every level the person reads, split into goals, skills, domain
knowledge and memory, and activity over time for the charts.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

CACHE = Path.home() / ".gyoza" / "metrics.json"
STALE = 6 * 3600  # weekly numbers take minutes to read from LangSmith, so they refresh in the background


def _label(scope: str) -> str:
    if scope == "org":
        return "Team"
    if scope.startswith("team:"):
        return f"Team: {scope[5:]}"
    if scope.startswith("person:"):
        return "You"
    name = scope.split(":", 1)[1]
    return {"claude-code": "Claude Code", "codex": "Codex"}.get(name.split("-", 2)[-1], f"Agent: {name}")


def _kind(path: str) -> str:
    if path == "goals.md":
        return "goals"
    if path.startswith("domain/"):
        return "domain"
    return "skills"


def levels(agent_names: list[str]) -> list[dict]:
    """Each level: its tested and new-today items by kind, and its memory."""
    from knowledge_factory.config import load_org
    from knowledge_factory.hub import Store
    from knowledge_factory.traces import pseudonym
    from knowledge_factory.views import lessons

    who = os.environ.get("KF_PERSON", "")
    if not who:
        return []
    org = load_org()
    store = Store(org.hub_prefix)
    me = pseudonym(who)
    scopes = {s["scope"]: s for s in lessons(org, store, who)}
    for name in agent_names:  # an agent's own level sits under the person who made it
        scope = org.scopes_of(me, name)[-1]
        if scope not in scopes:
            try:
                latest = store.kb(scope).pull()
                scopes[scope] = {"scope": scope, "lessons": [
                    {"path": p, "status": "production", "about": "", "content": c}
                    for p, c in sorted(latest.files.items()) if not p.startswith("proposals/")]}
            except Exception:  # noqa: BLE001 - an agent with nothing learned yet has no level
                continue
    out = []
    for scope, s in scopes.items():
        items: dict[str, list] = {"goals": [], "skills": [], "domain": []}
        for item in s["lessons"]:
            if item["path"].startswith("skills/") and not item["path"].endswith("/SKILL.md"):
                continue  # a skill's helper files open with the skill
            items[_kind(item["path"])].append(item)
        try:
            mem = store.mem(scope).load()
        except Exception:  # noqa: BLE001
            mem = {}
        out.append({"scope": scope, "label": _label(scope), **items,
                    "memory": {k: mem.get(k) or [] for k in ("facts", "episodes", "notes")},
                    "profile": mem.get("profile") or {}})
    order = {"Team": 0, "You": 2}
    return sorted(out, key=lambda x: (order.get(x["label"], 1 if x["label"].startswith("Team") else 3), x["label"]))


def chats_by_day(days: int = 30) -> list[dict]:
    """Claude Code and Codex chats started each day on this machine, from their own files."""
    from . import local

    since = time.time() - days * 86400
    count: Counter = Counter()
    for c in local.chats(days):
        if c["time"] >= since:
            count[(datetime.fromtimestamp(c["time"]).strftime("%Y-%m-%d"), c["tool"])] += 1
    start = datetime.fromtimestamp(since)
    out = []
    for i in range(days + 1):
        d = datetime.fromtimestamp(start.timestamp() + i * 86400).strftime("%Y-%m-%d")
        out.append({"day": d, "claude": count[(d, "claude")], "codex": count[(d, "codex")]})
    return out


def weekly() -> dict:
    """The last saved weekly numbers, and a background refresh when they are old."""
    data = json.loads(CACHE.read_text()) if CACHE.exists() else {"weeks": [], "at": 0}
    if time.time() - data.get("at", 0) > STALE:
        subprocess.Popen([sys.executable, "-m", "gyoza.knowledge"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True, cwd=str(Path.home()))
    return data


def refresh() -> None:
    from knowledge_factory import metrics
    from knowledge_factory.config import apply_env, load_org, settings
    from knowledge_factory.hub import Store

    apply_env()
    rows = metrics.weekly(Store(load_org().hub_prefix).kb("org").client, settings().trace_projects, weeks=8)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CACHE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"weeks": rows, "at": time.time()}))
    tmp.replace(CACHE)


def activity() -> dict:
    return {"days": chats_by_day(), **weekly()}


if __name__ == "__main__":
    refresh()
