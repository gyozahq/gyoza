"""Tickets: work items for a project. Starting one gives it a thread in its own copy of the repo;
the ticket follows that thread: doing while it runs, review when it has finished, done once merged."""

from __future__ import annotations

import fcntl
import io
import json
import os
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

FILE = Path.home() / ".gyoza" / "tickets.json"
STATES = ("todo", "doing", "review", "done")


def _load() -> dict:
    try:
        return json.loads(FILE.read_text())
    except (OSError, ValueError):
        return {"counts": {}, "items": []}


@contextmanager
def _change():
    """Gives the tickets to edit and saves them after, one process at a time."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        d = _load()
        yield d
        with tempfile.NamedTemporaryFile("w", dir=FILE.parent, prefix="tickets-", suffix=".tmp", delete=False) as tmp:
            tmp.write(json.dumps(d, indent=1))
        os.replace(tmp.name, FILE)


def _find(d: dict, tid: str) -> dict:
    t = next((x for x in d["items"] if x["id"].lower() == tid.lower()), None)
    if not t:
        raise SystemExit(f"No ticket {tid}.")
    return t


def all_tickets(project: str = "") -> list[dict]:
    items = _load()["items"]
    return [t for t in items if not project or t["project"] == str(Path(project).expanduser())]


def _code(project: str) -> str:
    """A short project code for ticket ids, e.g. GYOZA-3."""
    letters = "".join(ch for ch in Path(project).name.upper() if ch.isalnum())
    return letters[:5] or "T"


def add(project: str, title: str, body: str = "") -> dict:
    code = _code(project)
    with _change() as d:
        n = d.setdefault("counts", {}).get(code, 0) + 1
        d["counts"][code] = n
        t = {"id": f"{code}-{n}", "title": title.strip(), "body": body.strip(), "project": str(Path(project).expanduser()),
             "status": "todo", "agent": "", "copy": "", "branch": "", "chat": "", "session": "", "created": time.time(), "updated": time.time()}
        d["items"].append(t)
    return t


def update(tid: str, **fields) -> dict:
    if fields.get("status") and fields["status"] not in STATES:
        raise SystemExit(f"Status is one of {', '.join(STATES)}.")
    with _change() as d:
        t = _find(d, tid)
        t.update({k: v for k, v in fields.items() if k in ("title", "body", "status", "agent", "copy", "branch", "chat", "session")}, updated=time.time())
    return t


def prompt(t: dict) -> str:
    return f"{t['id']}: {t['title']}\n\n{t['body']}".strip()


def begin(tid: str) -> dict:
    """Gives the ticket its own copy of the repo (once) and marks it doing."""
    from . import git

    t = _find(_load(), tid)
    if not t["copy"] or not Path(t["copy"]).exists():
        c = git.isolate(t["project"], f"{t['id']} {t['title']}"[:40])
        t = update(tid, copy=c["path"], branch=c["branch"])
    return {**update(tid, status="doing"), "prompt": prompt(t)}


def merged(copy: str) -> None:
    """Called after a copy is merged back: its tickets are done."""
    with _change() as d:
        for t in d["items"]:
            if t["copy"] == copy:
                t.update(status="done", updated=time.time())


def _old_session(chat_id: str) -> str:
    """Read the session from the transcript for tickets that only stored a chat path."""
    tool, _, path = chat_id.partition(":")
    try:
        with Path(path).open(errors="replace") as transcript:
            for line in transcript:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if tool == "codex" and event.get("type") == "session_meta":
                    return event["payload"]["id"]
                if tool == "claude" and event.get("sessionId"):
                    return event["sessionId"]
    except OSError:
        pass
    raise SystemExit("Cannot recover the ticket's session from its chat. Set its session id with tickets set.")


def run(tid: str, tool: str, access: str = "edit", model: str = "", out=sys.stdout, *, say: str = "") -> int:
    """Starts (or continues) the ticket's thread without the app, streaming events like `gyoza chat`."""
    from . import chat

    t = _find(_load(), tid)
    resume = t.get("session") or (_old_session(t["chat"]) if t["chat"] else "")
    if resume:
        tool = t["agent"] or t["chat"].partition(":")[0] or tool
    t = begin(tid)
    update(tid, agent=tool)

    class Tee(io.TextIOBase):
        last: dict = {}
        session = resume

        def write(self, s: str) -> int:
            out.write(s)
            for line in s.splitlines():
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if e.get("t") == "session" and e.get("id"):
                    self.session = e["id"]
                elif e.get("t") == "done":
                    self.last = e
            return len(s)

        def flush(self) -> None:
            out.flush()

    text = say or "Continue this ticket."
    if not resume:
        text = t["prompt"] + ("\n\n" + say if say else "")
    stream = Tee()
    code = chat.send(tool, t["copy"], text, resume, out=stream, model=model, access=access)
    end = stream.last
    update(tid, session=stream.session, chat=end.get("chat") or t["chat"], status="review" if end.get("ok") else "todo")
    return code
