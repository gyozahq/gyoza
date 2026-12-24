"""The person's own chats, read from where Claude Code and Codex keep them on this machine,
grouped by the project folder they ran in. Nothing leaves the machine.
"""

from __future__ import annotations

import json
from pathlib import Path

from knowledge_factory import importer
from knowledge_factory.sync import START

FILES = ("CLAUDE.local.md", "AGENTS.override.md", "CLAUDE.md", "AGENTS.md")
OWN = (Path.home() / ".gyoza", Path.home() / ".knowledge-factory")  # agent workspaces, not the person's projects
TEMP = (Path("/tmp"), Path("/private/tmp"), Path("/private/var/folders"), Path("/var/folders"))


def _project(cwd: str) -> bool:
    """A folder the person works in: it still exists and is not a temporary or agent folder."""
    f = Path(cwd)
    return f.is_dir() and not any(o == f or o in f.parents for o in OWN + TEMP)


def _synced(folder: Path) -> bool:
    """Whether this folder's instruction files carry the person's knowledge."""
    return any((folder / f).is_file() and START in (folder / f).read_text(errors="replace") for f in FILES)


def _head(path: Path, tool: str) -> dict | None:
    """Folder and first request of a session, from the first lines of its file."""
    cwd, title = "", ""
    with path.open(errors="replace") as f:
        for i, line in enumerate(f):
            if i > 400 or (cwd and title):
                break
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if tool == "codex":
                p = d.get("payload") or {}
                if d.get("type") == "session_meta":
                    cwd = p.get("cwd", "")
                elif p.get("type") == "message" and p.get("role") == "user":
                    text = importer.clean("\n".join(b.get("text", "") for b in p.get("content") or [] if isinstance(b, dict)))
                    if text and not text.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md")):
                        title = text
            elif d.get("type") == "user" and not d.get("isMeta") and not d.get("isSidechain"):
                cwd = cwd or d.get("cwd", "")
                text = importer.clean(importer._text((d.get("message") or {}).get("content")))
                if text and not text.startswith(("<command-", "<local-command", "Caveat:")):
                    title = text
    if not cwd:
        return None
    return {"id": f"{tool}:{path}", "tool": tool, "cwd": cwd, "title": title.splitlines()[0][:120] if title else "(no message)",
            "time": path.stat().st_mtime}


def chats(days: int = 60) -> list[dict]:
    """Every Claude Code and Codex chat from the last `days`, newest first."""
    found = [(p, "claude") for p in importer.sessions(days)] + [(p, "codex") for p in importer.sessions(days, agent="codex")]
    out = [h for p, tool in found if (h := _head(p, tool)) and _project(h["cwd"])]
    return sorted(out, key=lambda c: -c["time"])


def projects(days: int = 60) -> list[dict]:
    """Project folders with their chats, most recently used first."""
    by: dict[str, dict] = {}
    for c in chats(days):
        p = by.setdefault(c["cwd"], {"path": c["cwd"], "name": Path(c["cwd"]).name, "time": c["time"], "chats": [],
                                      "synced": _synced(Path(c["cwd"]))})
        p["chats"].append(c)
    return list(by.values())


def chat(chat_id: str) -> dict:
    """One chat in full: each request with the agent's replies and the tools it used."""
    tool, _, path = chat_id.partition(":")
    p = Path(path)
    if not p.exists() or not any(root in p.parents for root in (importer.ROOT, importer.CODEX_ROOT)):
        return {"id": chat_id, "turns": []}
    turns = importer.codex_turns(p) if tool == "codex" else importer.turns(p)
    return {"id": chat_id, "tool": tool, "turns": turns, **noticed(p.stem[-36:] if tool == "codex" else p.stem)}


def noticed(session: str) -> dict:
    """What the knowledge factory saw in one chat: the problems it noted, and the lessons and memories
    that cite it. The factory names a chat by the first 12 characters of its session id."""
    from knowledge_factory.config import HOME

    key = session[:12]
    path = HOME / "moments" / f"{key}.json"
    moments = json.loads(path.read_text()).get("moments", []) if path.exists() else []
    taught = []
    log = HOME / "learned.jsonl"
    if log.exists():
        for line in log.read_text().splitlines():
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if key in d.get("evidence", []):
                taught.append(d)
    return {"moments": moments, "taught": taught}
