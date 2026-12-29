"""Tickets: work items for a project. Starting one gives it a thread in its own copy of the repo;
the ticket follows that thread: doing while it runs, review when it has finished, done once merged.
Another agent can take a ticket over: it gets its own thread in the same copy, and the ticket keeps both."""

from __future__ import annotations

import fcntl
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from . import report, vault

FILE = Path.home() / ".gyoza" / "tickets.json"
STATES = ("todo", "doing", "review", "done")
DEFAULT_MODEL = {"claude": "sonnet"}  # an agent not listed uses its own default
STRONGER_MODEL = {"claude": "opus"}  # used after a review sends a ticket back; others stay on their default
CLAUDE_MODELS = ("claude", "opus", "sonnet", "haiku", "fable")
WARM = 3600  # seconds Claude Code keeps a session's cache
SMALL = 80_000  # tokens: a colder session up to this size reloads for about what a new one costs


def _load() -> dict:
    """No file means no tickets. A file that can't be read is an error, so it is never saved over."""
    try:
        return json.loads(FILE.read_text())
    except FileNotFoundError:
        return {"counts": {}, "items": []}
    except (OSError, ValueError) as e:
        raise SystemExit(f"Could not read the tickets file: {e}")


@contextmanager
def _change():
    """Gives the tickets to edit and saves them after, one process at a time."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        d = _load()
        yield d
        with tempfile.NamedTemporaryFile("w", dir=FILE.parent, prefix="tickets-", suffix=".tmp", delete=False) as tmp:
            tmp.write(json.dumps(vault.redact(d), indent=1))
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


def add(project: str, title: str, body: str = "", pr: int = 0, fork: bool = False) -> dict:
    """`pr` is the number of the pull request the ticket fixes, and `fork` whether it comes from one."""
    code = _code(project)
    with _change() as d:
        n = d.setdefault("counts", {}).get(code, 0) + 1
        d["counts"][code] = n
        t = {"id": f"{code}-{n}", "title": title.strip(), "body": body.strip(), "project": str(Path(project).expanduser()),
             "status": "todo", "agent": "", "copy": "", "branch": "", "chat": "", "session": "", "note": "", "model": "", "created": time.time(), "updated": time.time()}
        if pr:
            t.update(pr=pr, fork=fork)
        d["items"].append(t)
    return vault.redact(t)


def process_start(pid: int) -> str:
    """A process start id, so a reused process number is not taken for the same run."""
    try:
        if sys.platform == "linux":
            return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19]
        done = subprocess.run(["ps", "-p", str(pid), "-o", "lstart="], capture_output=True, text=True, timeout=2)
        return done.stdout.strip() if done.returncode == 0 else ""
    except (OSError, IndexError, subprocess.SubprocessError):
        return ""


def update(tid: str, *, reviewed_checks: str = "", **fields) -> dict:
    if fields.get("status") and fields["status"] not in STATES:
        raise SystemExit(f"Status is one of {', '.join(STATES)}.")
    with _change() as d:
        t = _find(d, tid)
        if "review" in fields:
            t.pop("review_answered", None)
        # A merge or a hold for the person clears only the checks that reviewer saw.
        if reviewed_checks and reviewed_checks == t.get("unrun"):
            del t["unrun"]
        t.update({k: v for k, v in fields.items() if k in ("title", "body", "status", "agent", "copy", "branch", "chat", "session", "note", "model", "review", "who", "picture", "pictures", "risk")}, updated=time.time())
    return vault.redact(t)


def pictures(t: dict) -> list[str]:
    """Every screenshot kept on a ticket, oldest first, including one saved before lists."""
    out = []
    for p in [*(t.get("pictures") or []), t.get("picture") or ""]:
        if p and p not in out:
            out.append(p)
    return out


def add_pictures(tid: str, paths: list[str], cover: str = "") -> list[str]:
    """Keeps screenshots a run took on its ticket, without repeats, and only files that exist."""
    with _change() as d:
        t = _find(d, tid)
        pics = pictures(t)
        for p in [*paths, cover]:
            if p and p not in pics and Path(p).is_file():
                pics.append(p)
        if pics != (t.get("pictures") or []):
            t["pictures"] = pics
        if cover and Path(cover).is_file():
            t["picture"] = cover
        t["updated"] = time.time()
    return pics


def picture_taken(folder: str, path: str) -> None:
    """Keeps a screenshot a run in this folder took on its ticket, if there is one."""
    if t := active(folder):
        add_pictures(t["id"], [path])


def for_folder(folder: str, branch: str = "") -> dict | None:
    """The ticket working in this folder, else the newest one on this branch of its project."""
    from . import git

    f = Path(folder).expanduser().resolve()
    items = sorted(all_tickets(), key=lambda x: x.get("updated", 0), reverse=True)
    for t in items:
        if t.get("copy") and Path(t["copy"]).expanduser().resolve() == f:
            return t
    if not branch or not (repo := git.main_repo(f)):
        return None
    return next((t for t in items if t.get("branch") == branch and t.get("project")
                 and Path(t["project"]).expanduser().resolve() == repo), None)


def delete(tid: str) -> dict:
    """Removes a ticket that is not running. Its threads and its copy of the repo stay."""
    from .lead import alive

    with _change() as d:
        t = _find(d, tid)
        # A run's process counts even if the status was changed by hand while it goes.
        if alive(t) or (t.get("pid") and alive({**t, "status": "doing"})):
            raise SystemExit(f"{t['id']} is running. Stop it first.")
        d["items"].remove(t)
        if t.get("uid"):  # a shared ticket: the next sync removes it for everyone
            d.setdefault("gone", []).append(t["uid"])
    return {"deleted": t["id"]}


def _review(t: dict) -> str:
    if t.get("review_answered"):
        return ""
    return f"The last review asked for this:\n{t['review']}" if t.get("review") else ""


def prompt(t: dict) -> str:
    return "\n\n".join(x for x in (f"{t['id']}: {t['title']}\n\n{t['body']}".strip(), _review(t)) if x)


def model_for(t: dict, tool: str) -> str:
    """The person's pick if it is one of this agent's. Else the agent's default for tickets, or its
    stronger model while a review's notes are open on the ticket."""
    model = t.get("model") or ""
    owner = "claude" if model.startswith(CLAUDE_MODELS) else "grok" if model.startswith("grok") else "codex"
    if model and owner == tool:
        return model
    return (_review(t) and STRONGER_MODEL.get(tool)) or DEFAULT_MODEL.get(tool, "")


def running(copy: str, tool: str) -> None:
    """Records the process running this ticket's chat before the agent names its session."""
    with _change() as d:
        for t in d["items"]:
            if t.get("copy") == copy and t["status"] != "done":
                t.update(agent=tool, pid=os.getpid(), pid_start=process_start(os.getpid()), updated=time.time())


def released(copy: str) -> None:
    """Clears this process from its ticket when a chat ends without a session."""
    mine = os.getpid()
    with _change() as d:
        for t in d["items"]:
            if t.get("copy") == copy and t.get("pid") == mine:
                t.update(pid=0, pid_start="", updated=time.time())


def begin(tid: str) -> dict:
    """Gives the ticket its own copy of the repo (once) and marks it doing."""
    from . import git, pulls

    t = _find(_load(), tid)
    prs = pulls.list_open(t["project"], clashes=False)
    for pr in prs:
        if pr["ticket"] == t["id"] and pr["number"] != t.get("pr"):
            raise SystemExit(f"{tid} is covered by open pull request #{pr['number']}.")
    if not t["copy"] or not Path(t["copy"]).exists():
        if number := t.get("pr"):
            fixed = next((p for p in prs if p["number"] == number), None)
            if not fixed:
                raise SystemExit(f"Pull request #{number} is not open.")
            c = pulls.copy(t, fixed)
        else:
            c = git.isolate(t["project"], f"{t['id']} {t['title']}"[:40])
        t = update(tid, copy=c["path"], branch=c["branch"])
    with _change() as d:
        earlier = _find(d, tid)
        earlier.pop("pid", None)  # left by an earlier run; `run` sets its own
        earlier.pop("pid_start", None)
    return {**update(tid, status="doing", note=""), "prompt": prompt(t)}


def history(t: dict) -> list[dict]:
    """Every thread this ticket has had, oldest first: [{"agent", "session", "chat"}]."""
    out, seen = [], set()

    def add(agent: str, session: str = "", chat: str = "") -> None:
        agent, session, chat = agent or "", session or "", chat or ""
        key = chat or (f"{agent}:{session}" if session else "")
        if not key:
            return
        if key in seen or (session and f"{agent}:{session}" in seen):
            for item in out:
                if item["agent"] == agent and ((session and item["session"] == session) or (chat and item["chat"] == chat)):
                    item["session"], item["chat"] = session or item["session"], chat or item["chat"]
                    if item["chat"]:
                        seen.add(item["chat"])
                    if item["session"]:
                        seen.add(f"{agent}:{item['session']}")
                    return
            return
        seen.add(key)
        if session:
            seen.add(f"{agent}:{session}")
        out.append({"agent": agent, "session": session, "chat": chat})

    for item in t.get("history") or []:
        if isinstance(item, dict):
            add(item.get("agent", ""), item.get("session", ""), item.get("chat", ""))
    raw = t.get("threads") or {}
    if isinstance(raw, dict):
        for agent, entry in raw.items():
            for x in entry if isinstance(entry, list) else [entry]:
                if isinstance(x, dict):
                    add(agent, x.get("session", ""), x.get("chat", ""))
    chat_id, agent = t.get("chat") or "", (t.get("chat") or "").partition(":")[0] or t.get("agent", "")
    if (chat_id or t.get("session")) and not any(x["agent"] == agent for x in out):
        add(agent, t.get("session", ""), chat_id)
    return out


def _threads(t: dict) -> dict:
    """The newest thread with each agent that worked on it: {agent: {"session", "chat"}}."""
    threads = {}
    for item in history(t):
        if item["agent"]:
            threads[item["agent"]] = {"session": item["session"], "chat": item["chat"]}
    return threads


def _remember(t: dict, agent: str, session: str = "", chat: str = "") -> dict:
    """Adds this thread, or fills in the newest one with the same agent when it is the same session or chat."""
    items = history(t)
    last = next((x for x in reversed(items) if x["agent"] == agent), None)
    same = bool(last) and (
        (session and session == last["session"]) or (chat and chat == last["chat"])
        or (session and not last["session"] and (not last["chat"] or not chat or chat == last["chat"]))
        or (chat and not last["chat"] and (not last["session"] or not session or session == last["session"]))
    )
    if same:
        last["session"], last["chat"] = session or last["session"], chat or last["chat"]
    elif session or chat:
        items.append({"agent": agent, "session": session or "", "chat": chat or ""})
    t["history"] = items
    t["threads"] = _threads({"history": items})
    return t["threads"]


RUN_RULES = """Work in this ticket's copy. Do not commit, ask for permission to commit, or make another copy.
Gyoza commits your changes here when you finish successfully.
If the work is finished but you cannot run a check, list the steps under "Checks not run:" for review.
Only if the work itself is unfinished or blocked, start your final reply with "Not done:" and say what you need from the person."""


UNRUN = "Checks not run:"
STOP = re.compile(r"(?im)^[ \t*#_-]*(not done|blocked)[*_ ]*(?:[:.!—-]|$)")


def active(copy: str) -> dict | None:
    """The open ticket that owns this folder, if any."""
    f = Path(copy).expanduser().resolve()
    return next((t for t in all_tickets() if t["status"] != "done"
                 and (t.get("copy") == copy or (t.get("copy") and Path(t["copy"]).expanduser().resolve() == f))), None)


def finish(t: dict, reply: str, access: str) -> str:
    """Check the agent's final reply and save successful edits before review."""
    from . import git

    if STOP.search(reply):
        return "Your check: " + reply.strip()
    if access == "plan":
        return ""
    copy = t["copy"]
    try:
        with git.copy_lock(copy):
            git._copy_repo(Path(copy).resolve())
            if git._git(copy, "branch", "--show-current") != t["branch"]:
                return "Your check: The copy is no longer on the ticket branch."
            if git._git(copy, "status", "--porcelain") or git._merging(copy):
                git.commit(copy, f"{t['title']} ({t['id']})")
    except (OSError, SystemExit, subprocess.TimeoutExpired) as e:
        return f"Your check: Could not commit the ticket copy. {e}"
    marker = re.search(r"(?im)^[ \t*#_-]*Checks not run[*_ ]*:", reply)
    checks = reply[marker.end():].strip("* \n") if marker else ""
    if checks and checks.casefold().rstrip(".") != "none":
        # The app clears the visible note on a follow-up. Keep the full steps until review.
        with _change() as d:
            current = _find(d, t["id"])
            previous = current.get("unrun", "")
            current["unrun"] = f"{previous}\n{checks}" if previous else checks
    return ""


def end(tid: str, ok: str | bool = "", agent: str = "", chat: str = "", session: str = "", limit: str = "",
        access: str = "edit") -> dict:
    """A stopped run keeps its copy and a note for the person. A finished one gets its change's risk tier."""
    from . import risk

    try:
        copy = _find(_load(), tid)["copy"] if ok else ""
        tier = risk.of_copy(copy) if copy and Path(copy).is_dir() else None
    except (OSError, SystemExit, subprocess.TimeoutExpired):
        tier = None
    with _change() as d:
        t = _find(d, tid)
        agent, threads = agent or t["agent"], _threads(t)
        if chat or session:
            old = threads.get(agent, {"session": "", "chat": ""})
            kept = old["session"] if chat in ("", old["chat"]) else ""
            threads = _remember(t, agent, session or kept, chat or old["chat"])
        else:
            t["history"], t["threads"] = history(t), threads
        if ok and access != "plan" and t.get("review"):
            t["review_answered"] = True
        note = t.get("note", "")
        if ok:
            note = f"{UNRUN} {t['unrun']}"[:600] if t.get("unrun") else ""
        else:
            note = limit or note or f"{agent.title()}: did not finish"
        t.update(threads.get(agent, {"session": "", "chat": ""}), agent=agent, threads=threads, history=t["history"],
                 updated=time.time(), pid=0, pid_start="", status="review" if ok else "todo",
                 note=note, **({"risk": tier} if tier else {}))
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
            threads = _remember(t, tool, session, chat.saved(tool, session))
            # pid is this run's process while it goes, so a long run is not taken for a stopped one.
            pid = 0 if run else os.getpid()
            t.update(threads[tool], agent=tool, threads=threads, history=t["history"], pid=pid,
                     pid_start="" if run else process_start(pid), updated=time.time())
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


def _cheap_to_resume(tool: str, session: str) -> bool:
    """Whether continuing this session costs less than a new thread with a summary. A Claude session
    whose cache has expired writes its whole history again, so only a small one is worth it."""
    from . import chat

    path = chat.saved(tool, session).partition(":")[2]
    if not path:
        return False
    if tool != "claude":
        return True
    size, at = chat.context(path)
    return time.time() - at < WARM or size <= SMALL


def merged(copy: str) -> str:
    """Called after a copy is merged back: its tickets are done. The merge has already happened, so a
    failure here is returned as a note, not raised."""
    try:
        with _change() as d:
            for t in d["items"]:
                if t["copy"] == copy:
                    t.update(status="done", updated=time.time())
    except (OSError, SystemExit) as e:
        return f"The ticket was not marked done. {e}"
    return ""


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
                if tool in ("claude", "grok") and event.get("sessionId"):
                    return event["sessionId"]
    except OSError:
        pass
    return ""


def _keep_report(tid: str, r: dict, tool: str, ok: bool) -> None:
    """Keeps what the last run did on its ticket, for the ticket and its push notice."""
    with _change() as d:
        t = next((x for x in d["items"] if x["id"] == tid), None)
        if t:
            t["report"] = {**r, "at": time.time(), "agent": tool, "ok": bool(ok)}


def run(tid: str, tool: str, access: str = "edit", model: str = "", out=sys.stdout, *, say: str = "",
        without: list[str] | None = None, background: bool = False) -> int:
    """Starts (or continues) the ticket's thread with this agent without the app, streaming events like
    `gyoza chat`. It resumes the stored session when that is the cheaper way. A new thread on a ticket
    with earlier work, by another agent or the same one, gets the ticket and the work so far.
    A new Claude thread loads the person's whole setup unless `without` names something to leave out."""
    from . import chat

    t = _find(_load(), tid)
    threads = _threads(t)
    mine = threads.get(tool, {"session": "", "chat": ""})
    resume = mine["session"] or (_old_session(mine["chat"]) if mine["chat"] else "")
    takes_over = bool(threads.keys() - {tool}) and (not resume or t["agent"] != tool)
    if resume and not _cheap_to_resume(tool, resume):
        resume = ""
    t = begin(tid)
    worked = bool(threads)
    first = _handover(t, tool) if takes_over or (worked and not resume) else _review(t) if resume else t["prompt"]
    with _change() as d:
        found = _find(d, tid)
        found.update(mine, agent=tool, threads=_threads(found), history=history(found), pid=os.getpid(),
                     pid_start=process_start(os.getpid()), **({"model": model} if model else {}))

    class Tee(io.TextIOBase):
        last: dict = {}
        session = resume

        def __init__(self) -> None:
            super().__init__()
            self.seen: list[dict] = []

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
                if e.get("t") in ("tool", "output", "done"):
                    self.seen.append(e)
            return len(s)

        def flush(self) -> None:
            out.flush()

    text = "\n\n".join(x for x in (first, say) if x) or "Continue this ticket."
    stream = Tee()
    before = report.head(t["copy"])
    code = chat.send(tool, t["copy"], text, resume, out=stream, model=model or model_for(t, tool), access=access,
                     without=without, background=background, unattended=True, untrusted=bool(t.get("pr") or t.get("fork")))
    last = stream.last
    ok = not code and last.get("ok", False)
    end(tid, ok, tool, last.get("chat", ""), stream.session, last.get("limit", ""), access=access)
    _keep_report(tid, report.build(stream.seen, report.changed(t["copy"], before)), tool, ok)
    if ok or last.get("limit"):  # a quick failure waits for the lead's usual turn, so it can't loop
        from . import agents

        agents.wake(t["project"])
    return 0 if ok else 1
