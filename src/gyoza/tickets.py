"""Tickets: work items for a project. Starting one gives it a thread in its own copy of the repo;
the ticket follows that thread: doing while it runs, review when it has finished, done once merged.
Another agent can take a ticket over: it gets its own thread in the same copy, and the ticket keeps both."""

from __future__ import annotations

import fcntl
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

FILE = Path.home() / ".gyoza" / "tickets.json"
STATES = ("todo", "doing", "review", "done")
DEFAULT_MODEL = {"claude": "sonnet"}  # an agent not listed uses its own default
CLAUDE_MODELS = ("claude", "opus", "sonnet", "haiku", "fable")
WARM = 3600  # seconds Claude Code keeps a session's cache
SMALL = 80_000  # tokens: a colder session up to this size reloads for about what a new one costs
# By the ticket's size: the Claude model, and the Codex thinking level ("" keeps the person's own).
ROUTES = {"small": ("haiku", "low"), "normal": ("sonnet", ""), "large": ("opus", "")}
UP = {"haiku": "sonnet", "sonnet": "opus", "opus": "opus"}
ROUTER = ("You choose how strong a model a coding ticket needs. small: one clear change in a few places, "
          "with the cause or the wanted result stated. large: moves or rewrites code, spans many parts of the app, "
          "needs a design choice, or is unclear. normal: everything else. Give the reason in one short plain sentence.")
SCHEMA = {"type": "object", "properties": {"size": {"enum": list(ROUTES)}, "why": {"type": "string"}}, "required": ["size", "why"]}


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
             "status": "todo", "agent": "", "copy": "", "branch": "", "chat": "", "session": "", "note": "", "model": "", "created": time.time(), "updated": time.time()}
        d["items"].append(t)
    return t


def update(tid: str, **fields) -> dict:
    if fields.get("status") and fields["status"] not in STATES:
        raise SystemExit(f"Status is one of {', '.join(STATES)}.")
    with _change() as d:
        t = _find(d, tid)
        t.update({k: v for k, v in fields.items() if k in ("title", "body", "status", "agent", "copy", "branch", "chat", "session", "note", "model", "route")}, updated=time.time())
    return t


def prompt(t: dict) -> str:
    return f"{t['id']}: {t['title']}\n\n{t['body']}".strip()


def _ask(text: str) -> dict:
    """Has the cheapest Claude model read a ticket: one call with no tools, settings or saved chat."""
    from . import chat

    env = chat._env()
    cmd = [shutil.which("claude", path=env["PATH"]) or "claude", "-p", text, "--model", "haiku", "--tools", "",
           "--system-prompt", ROUTER, "--json-schema", json.dumps(SCHEMA), "--setting-sources", "",
           "--strict-mcp-config", "--no-session-persistence", "--output-format", "json"]
    r = subprocess.run(cmd, env=env, cwd=Path.home(), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    return json.loads(r.stdout)["structured_output"]


def route(tid: str) -> dict:
    """Chooses a ticket's model from its size, once, unless the person picked one. If the choice
    can't be made, the ticket keeps the default."""
    t = _find(_load(), tid)
    if t.get("model") or t.get("route"):
        return t
    try:
        said = _ask(prompt(t))
        model, effort = ROUTES[said["size"]]
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
        return t
    return update(tid, route={"model": model, "effort": effort, "why": str(said.get("why", ""))[:200]})


def escalate(tid: str, why: str) -> dict:
    """Moves a ticket one model up after its work was sent back. A model the person picked stays."""
    t = _find(_load(), tid)
    model = (t.get("route") or {}).get("model") or DEFAULT_MODEL["claude"]
    if t.get("model"):
        return t
    return update(tid, route={"model": UP.get(model, "opus"), "effort": "high", "why": why})


def model_for(t: dict, tool: str) -> str:
    """The person's pick if it is one of this agent's, else the routed model, else the agent's default."""
    model = t.get("model", "")
    if model and model.startswith(CLAUDE_MODELS) == (tool == "claude"):
        return model
    routed = (t.get("route") or {}).get("model", "") if tool == "claude" else ""
    return routed or DEFAULT_MODEL.get(tool, "")


def effort_for(t: dict, tool: str) -> str:
    """Codex keeps its own model and is routed by thinking level."""
    return (t.get("route") or {}).get("effort", "") if tool == "codex" and not t.get("model") else ""


def begin(tid: str) -> dict:
    """Gives the ticket its own copy of the repo (once) and marks it doing."""
    from . import git

    t = _find(_load(), tid)
    if not t["copy"] or not Path(t["copy"]).exists():
        c = git.isolate(t["project"], f"{t['id']} {t['title']}"[:40])
        t = update(tid, copy=c["path"], branch=c["branch"])
    return {**update(tid, status="doing", note=""), "prompt": prompt(t)}


def _threads(t: dict) -> dict:
    """The ticket's thread with each agent that worked on it: {agent: {"session", "chat"}}."""
    threads = dict(t.get("threads") or {})
    if t["chat"] or t.get("session"):
        threads.setdefault(t["chat"].partition(":")[0] or t["agent"], {"session": t.get("session", ""), "chat": t["chat"]})
    return threads


def end(tid: str, ok: str | bool = "", agent: str = "", chat: str = "", session: str = "", limit: str = "") -> dict:
    """Records how a run ended. A failed run leaves a note, and only a ticket without any work goes back to todo."""
    from . import git

    with _change() as d:
        t = _find(d, tid)
        agent, threads = agent or t["agent"], _threads(t)
        if chat or session:
            old = threads.get(agent, {"session": "", "chat": ""})
            kept = old["session"] if chat in ("", old["chat"]) else ""
            threads[agent] = {"session": session or kept, "chat": chat or old["chat"]}
        worked = ok or (Path(t["copy"] or "/none").is_dir() and git.work(t["copy"]))
        t.update(threads.get(agent, {"session": "", "chat": ""}), agent=agent, threads=threads, updated=time.time(),
                 status="review" if worked else "todo", note="" if ok else limit or f"{agent.title()}: did not finish")
    return t


def note(copy: str, tool: str, session: str, run: dict | None = None) -> None:
    """Keeps a run on the ticket of this copy: its session as soon as it starts, so a run that is
    killed can still be continued, and what it used once it ends."""
    from . import chat

    mine = lambda d: next((t for t in d["items"] if t["copy"] == copy and t["status"] != "done"), None)
    if not session or not mine(_load()):
        return
    with _change() as d:
        if t := mine(d):
            threads = _threads(t)
            threads[tool] = {"session": session, "chat": chat.saved(tool, session)}
            t.update(threads[tool], agent=tool, threads=threads, updated=time.time())
            if run:
                t.setdefault("runs", []).append(run)


def _last_reply(t: dict) -> str:
    """The last thing an agent said in the ticket's thread, leaving out plan limit messages."""
    from knowledge_factory import importer

    from .chat import LIMIT

    tool, _, path = t["chat"].partition(":")
    try:
        turns = (importer.codex_turns if tool == "codex" else importer.turns)(Path(path))
    except OSError:
        return ""
    replies = (r for turn in reversed(turns) for r in reversed(turn["replies"]))
    return next((r[-2000:] for r in replies if not LIMIT.search(r)), "")


def _handover(t: dict, tool: str) -> str:
    """What a new thread needs to carry a ticket on: the ticket and the work so far."""
    from . import git

    others = " and ".join(a.title() for a in _threads(t) if a != tool) or "An earlier run"
    said = _last_reply(t)
    return (f"{prompt(t)}\n\n{others} already worked on this ticket in this folder. Continue from that work; "
            f"do not start over.\n\n{git.work(t['copy']) or 'No files have changed yet.'}"
            + (f"\n\nLast reply:\n{said}" if said else ""))


def _cheap_to_resume(tool: str, session: str, new_model: bool = False) -> bool:
    """Whether continuing this session costs less than a new thread with a summary. A Claude session
    whose cache has expired, or that moves to another model, writes its whole history again, so only
    a small one is worth it."""
    from . import chat

    path = chat.saved(tool, session).partition(":")[2]
    if not path:
        return False
    if tool != "claude":
        return True
    size, at = chat.context(path)
    return (not new_model and time.time() - at < WARM) or size <= SMALL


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
    return ""


def run(tid: str, tool: str, access: str = "edit", model: str = "", out=sys.stdout, *, say: str = "",
        without: list[str] | None = None) -> int:
    """Starts (or continues) the ticket's thread with this agent without the app, streaming events like
    `gyoza chat`. It resumes the stored session when that is the cheaper way. A new thread on a ticket
    with earlier work, by another agent or the same one, gets the ticket and the work so far."""
    from . import chat

    t = _find(_load(), tid)
    threads = _threads(t)
    mine = threads.get(tool, {"session": "", "chat": ""})
    resume = mine["session"] or (_old_session(mine["chat"]) if mine["chat"] else "")
    takes_over = bool(threads.keys() - {tool}) and (not resume or t["agent"] != tool)
    before = t = update(tid, model=model) if model else route(tid)
    if say and t["status"] == "review":
        t = escalate(tid, "Sent back with review notes.")
    if resume and not _cheap_to_resume(tool, resume, model_for(t, tool) != model_for(before, tool)):
        resume = ""
    t = begin(tid)
    worked = bool(threads)
    first = _handover(t, tool) if takes_over or (worked and not resume) else "" if resume else t["prompt"]
    with _change() as d:
        _find(d, tid).update(mine, agent=tool, threads=threads)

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

    text = "\n\n".join(x for x in (first, say) if x) or "Continue this ticket."
    stream = Tee()
    code = chat.send(tool, t["copy"], text, resume, out=stream, model=model or model_for(t, tool), effort=effort_for(t, tool),
                     access=access, without=without)
    last = stream.last
    end(tid, last.get("ok", False), tool, last.get("chat", ""), stream.session, last.get("limit", ""))
    return code
