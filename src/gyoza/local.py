"""The person's local Claude Code, Codex and Grok Build chats,
grouped by the project folder they ran in. Nothing leaves the machine.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import tempfile
import time
from datetime import datetime
from itertools import chain
from pathlib import Path

from knowledge_factory import importer

from . import grok, images, tickets

START = "<!-- knowledge-factory:start -->"  # the same marker knowledge_factory.sync writes

ADDED = Path.home() / ".gyoza" / "projects.jsonl"
MARKS = Path.home() / ".gyoza" / "threads.json"  # names, pins and archiving, by thread id
HEADS = Path.home() / ".gyoza" / "heads.json"  # cwd, title and how each chat ended, keyed by mtime and size
FILES = ("CLAUDE.local.md", "AGENTS.override.md", "CLAUDE.md", "AGENTS.md")
OWN = (Path.home() / ".gyoza", Path.home() / ".knowledge-factory")  # agent workspaces, not the person's projects
TEMP = (Path("/tmp"), Path("/private/tmp"), Path("/private/var/folders"), Path("/var/folders"))


CHATS = Path.home() / ".gyoza" / "chats"  # chats that belong to no project
COPIES = Path.home() / ".gyoza" / "worktrees"  # threads that work in their own copy of a repo
# Claude stores a slash command as tags; the person typed the name and any arguments.
_COMMAND = re.compile(
    r"<command-name>\s*(/?[^<]*?)\s*</command-name>"
    r"(?:\s*<command-message>.*?</command-message>)?"
    r"(?:\s*<command-args>(.*?)</command-args>)?",
    re.S,
)


_MCP_TOOL = re.compile(r"^mcp__(.+?)__(.+)$")


def chat_mcp(name: str) -> str:
    """The connector in a Claude MCP tool name, or empty."""
    hit = _MCP_TOOL.match(name or "")
    return hit.group(1) if hit else ""


def command_said(text: str) -> str:
    """A slash-command envelope as `/name` plus arguments, or empty if it is not one."""
    if not (text or "").startswith("<command-"):
        return ""
    m = _COMMAND.search(text)
    if not m:
        return ""
    name = (m.group(1) or "").strip()
    if name and not name.startswith("/"):
        name = "/" + name
    args = (m.group(2) or "").strip()
    return f"{name} {args}".strip()


def person_said(text: str) -> str:
    """The person's message. Command envelopes become `/name args`; tool notes are dropped."""
    if text.startswith("<command-"):
        return command_said(text)
    if text.startswith(("<local-command", "Caveat:")):
        return ""
    return text


def _project(cwd: str) -> bool:
    """A folder the person works in: it still exists and is not a temporary or agent folder."""
    f = Path(cwd)
    if COPIES in f.parents or f == CHATS:
        return f.is_dir()
    return f.is_dir() and not any(o == f or o in f.parents for o in OWN + TEMP)


def _home_of(cwd: str) -> str:
    """The project a chat belongs to: a thread's copy counts as the repo it was copied from."""
    if COPIES not in Path(cwd).parents:
        return cwd
    from .git import main_repo

    repo = main_repo(cwd)
    return str(repo) if repo else cwd


def _synced(folder: Path) -> bool:
    """Whether this folder's instruction files carry the person's knowledge."""
    return any((folder / f).is_file() and START in (folder / f).read_text(errors="replace") for f in FILES)


_heads: dict | None = None
_heads_dirty = False
_chats: dict[tuple, dict] = {}  # parsed chat bodies, by path, mtime and size


def _load_heads() -> dict:
    global _heads
    if _heads is None:
        try:
            _heads = json.loads(HEADS.read_text())
        except (FileNotFoundError, ValueError):
            _heads = {}
    return _heads


def _save_heads() -> None:
    """Writes the head cache after a listing, so the next process can skip unchanged files."""
    global _heads_dirty
    if not _heads_dirty or _heads is None:
        return
    try:
        HEADS.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=HEADS.parent, prefix="heads-", suffix=".tmp", delete=False) as tmp:
            tmp.write(json.dumps(_heads))
        os.replace(tmp.name, HEADS)
    except OSError:
        return  # only a cache: listing works without it
    _heads_dirty = False


def _ending(path: Path, tool: str) -> tuple[str, bool]:
    """How the latest turn ended, and whether the file holds that end."""
    return _codex_end(_tail(path)) if tool == "codex" else _claude_end(_tail(path))


CONTINUED = re.compile(r'^Continue the thread “(.+?)” here\.')


def _short_title(text: str) -> str:
    """A thread's first line as a short title. A handover prompt keeps its source title."""
    line = text.splitlines()[0].strip() if text else ""
    if m := CONTINUED.match(line):
        line = f"{m.group(1)} (continued)"
    return line[:120]


def _head(path: Path, tool: str) -> dict | None:
    """Folder and first request of a session, from the first lines of its file."""
    global _heads_dirty
    try:
        st = path.stat()
    except OSError:
        return None
    key, cache = str(path), _load_heads()
    hit = cache.get(key)
    if hit and len(hit) == 7 and hit[0] == st.st_mtime and hit[1] == st.st_size:
        cwd, title, ended, closed, script = hit[2:]
    else:
        cwd, title, script = "", "", False
        history = _codex_history(path) if tool == "codex" else []
        with path.open(errors="replace") as f:
            for i, line in enumerate(chain([f.readline()], history, f)):
                if i > 400 or (cwd and title):
                    break
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if tool == "codex":
                    p = d.get("payload") or {}
                    if d.get("type") == "session_meta":
                        script = script if cwd else p.get("source") == "exec"
                        cwd = cwd or p.get("cwd", "")  # the file's own comes before its history's
                    elif p.get("type") == "message" and p.get("role") == "user":
                        text = importer.clean("\n".join(b.get("text", "") for b in p.get("content") or [] if isinstance(b, dict)))
                        if text and not text.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md")):
                            title = text
                elif d.get("type") == "user" and not d.get("isMeta") and not d.get("isSidechain"):
                    script = script if cwd else d.get("entrypoint") == "sdk-cli"
                    cwd = cwd or d.get("cwd", "")
                    raw = importer.clean(importer._text((d.get("message") or {}).get("content")))
                    text = person_said(raw)
                    # A bare command such as /clear says nothing about the thread, so it is not its title.
                    if text and (" " in text or not raw.startswith("<command-")):
                        title = text
        if not cwd:
            return None
        title = _short_title(title) if title else "(no message)"
        ended, closed = _ending(path, tool)
        cache[key] = [st.st_mtime, st.st_size, cwd, title, ended, closed, script]
        _heads_dirty = True
    at = st.st_mtime
    return {"id": f"{tool}:{path}", "tool": tool, "cwd": cwd, "title": title,
            "time": at, "state": _state(ended, closed, at), **({"script": True} if script else {})}


def marks(*, internal=False) -> dict:
    """Thread labels and flags. Only the poller needs the saved watch state."""
    try:
        every = json.loads(MARKS.read_text())
        if not internal:
            for mark in every.values():
                mark.pop("ci", None)
                mark.pop("pr", None)
                mark.pop("checkpoint", None)
        return every
    except (FileNotFoundError, ValueError):
        return {}


def _file(chat_id: str) -> Path | None:
    """The chat file a thread id names, only if it is one of the tools' chat files."""
    p = Path(chat_id.partition(":")[2])
    ours = any(root in p.parents for root in (importer.ROOT, importer.CODEX_ROOT, grok.ROOT))
    return p if ours and ".." not in p.parts and p.is_file() else None


def mark(chat_id: str, **changes: str) -> dict:
    """Renames (title), pins (pinned), archives (archived), moves (project) or links (handed_from,
    handed_to) a thread; an empty value undoes it. Only Gyoza's own file is written, never the chat."""
    if not _file(chat_id):
        raise ValueError(f"no such thread: {chat_id}")
    if unknown := set(changes) - {"title", "pinned", "archived", "project", "handed_from", "handed_to"}:
        raise ValueError(f"a thread has a title, pinned, archived, project, handed_from and handed_to, not {', '.join(unknown)}")
    if (folder := changes.get("project")) and not Path(folder).is_dir():
        raise ValueError(f"no such folder: {folder}")
    return update_mark(chat_id, {k: " ".join(v.split())[:120] if k == "title"
                                 else v if k in ("project", "handed_from", "handed_to") else v == "on"
                                 for k, v in changes.items()})


def update_mark(chat_id: str, changes: dict, expected=None) -> dict:
    """A poll finishing after a watch was removed must not restore it. `expected` is the (key, value)
    pair the stored mark must still hold; the change is dropped otherwise."""
    MARKS.parent.mkdir(parents=True, exist_ok=True)
    with MARKS.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        every = json.loads(MARKS.read_text()) if MARKS.exists() else {}  # a broken file is not written over
        one = every.pop(chat_id, {})
        if expected is not None and one.get(expected[0]) != expected[1]:
            return one
        one.update(changes)
        if one := {k: v for k, v in one.items() if v}:
            every[chat_id] = one
        new = MARKS.with_suffix(".new")
        new.write_text(json.dumps(every, indent=1))
        os.replace(new, MARKS)
    return one


def _rename_handed(row: dict) -> dict:
    """The handover links under the names the app reads, the same as Rust's."""
    for old, new in (("handed_from", "handedFrom"), ("handed_to", "handedTo")):
        if old in row:
            row[new] = row.pop(old)
    return row


def chats(days: int | None = 60, since: float = 0) -> list[dict]:
    """Every local chat from the last `days` (None for all history), newest first.
    With `since`, only files changed after that time are opened."""
    if days is None:
        found = ([(p, "claude") for p in importer.ROOT.glob("*/*.jsonl")]
                 + [(p, "codex") for p in importer.CODEX_ROOT.glob("*/*/*/*.jsonl")])
    else:
        found = [(p, "claude") for p in importer.sessions(days)] + [(p, "codex") for p in importer.sessions(days, agent="codex")]
    cutoff = time.time() - days * 86400 if days is not None else 0
    found.extend((p, "grok") for p in grok.ROOT.glob("*.jsonl") if p.stat().st_mtime >= cutoff)
    out = [h for p, tool in found if p.stat().st_mtime > since and (h := _head(p, tool)) and _project(h["cwd"])]
    _save_heads()
    marked = marks()
    listed = sorted((_rename_handed({**c, **marked.get(c["id"], {})}) for c in out), key=lambda c: -c["time"])
    _settle(listed)
    return _once(listed)


def _settle(chats: list[dict]) -> None:
    """Stops work that is over from asking for the person: a thread in the copy of a ticket that is
    done, or that has since been run again, counts as done."""
    every, seen = tickets.all_tickets(), set()
    for c in chats:  # newest first
        owners = [t for t in every if t.get("copy") == c["cwd"]]
        if not owners:
            continue
        over = c["cwd"] in seen or all(t["status"] == "done" or (t["status"] == "doing" and t.get("updated", 0) > c["time"]) for t in owners)
        seen.add(c["cwd"])
        if over and c["state"] in ("failed", "waiting"):
            c["state"] = "done"


def _once(chats: list[dict]) -> list[dict]:
    """One row per conversation. Codex can import a Claude chat and lists what it imported; the row
    kept is the side that was carried on, the original if neither was, and both if both were."""
    try:
        records = json.loads((importer.CODEX_ROOT.parent / "external_agent_session_imports.json").read_text())["records"]
    except (OSError, ValueError, KeyError, TypeError):
        return chats
    hidden = set()
    for r in records:
        original = next((c for c in chats if c["id"] == f"claude:{r.get('source_path')}"), None)
        copy = next((c for c in chats if c["tool"] == "codex" and c["id"].endswith(f"{r.get('imported_thread_id')}.jsonl")), None)
        if not original or not copy:
            continue
        later = r.get("imported_at", 0) + 60
        if copy["time"] <= later:
            hidden.add(copy["id"])
        elif original["time"] <= later:
            hidden.add(original["id"])
    return [c for c in chats if c["id"] not in hidden]


def _added() -> set[str]:
    try:
        return {json.loads(line) for line in ADDED.read_text().splitlines()}
    except FileNotFoundError:
        return set()


def remember_project(folder: Path) -> None:
    if str(folder) not in _added():
        ADDED.parent.mkdir(parents=True, exist_ok=True)
        with ADDED.open("a") as f:
            f.write(json.dumps(str(folder)) + "\n")


LIVE = 30  # seconds after its last write that a copy still counts a chat as running
STUCK = 3600  # the same, while a tool call has no result yet; after this it counts as stopped
# user records nothing replies to: an interrupt, and what a local command printed
QUIET = ("[Request interrupted", "<local-command-", "<bash-", "<turn_aborted>")
ASKS = ("AskUserQuestion", "ask_user_question", "ExitPlanMode")  # tools that wait for the person


def live() -> list[dict]:
    """The chats being written right now, whoever started them."""
    return [c for c in chats(1, time.time() - STUCK) if c.get("state") == "live"]


def _tail(path: Path) -> list[dict]:
    """The last records of a chat file, enough to see how the latest turn ended."""
    try:
        size = path.stat().st_size
        with path.open("rb") as f:
            if size > 65536:
                f.seek(size - 65536)
                f.readline()
            raw = f.read().decode("utf-8", "replace")
    except OSError:
        return []
    out = []
    for line in raw.splitlines()[-120:]:
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def _asked(text: str) -> bool:
    return text.strip().endswith("?")


def _claude_said(d: dict) -> str:
    content = (d.get("message") or {}).get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def _claude_end(records: list[dict]) -> tuple[str, bool]:
    """How a Claude chat's latest turn ended, and whether the file holds that end."""
    pending: dict[str, bool] = {}
    last_text, last_user, plan, ended, closed = "", "", False, "", False
    why = ""  # what the latest failure said
    unread = False  # a message or tool result the agent has not replied to yet
    for d in records:
        kind = d.get("type")
        if kind == "assistant" and not d.get("isSidechain"):
            for b in (d.get("message") or {}).get("content") or []:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "tool_use":
                    pending[str(b.get("id") or "")] = b.get("name") in ASKS
                    unread = False
                elif b.get("type") == "text" and (x := str(b.get("text") or "").strip()):
                    last_text, ended, closed, unread = x, "", False, False
            if d.get("error"):  # after the text, which is the error message itself
                ended, closed, why = "failed", True, last_text
        elif kind == "user" and not d.get("isMeta") and not d.get("isSidechain"):
            content = (d.get("message") or {}).get("content")
            results = [b for b in content if isinstance(b, dict) and b.get("type") == "tool_result"] if isinstance(content, list) else []
            if results:
                unread = True
                for b in results:
                    pending.pop(str(b.get("tool_use_id") or ""), None)
            else:
                last_user = _claude_said(d)
                plan = d.get("permissionMode") == "plan"
                last_text, ended, closed, unread = "", "", False, not last_user.startswith(QUIET)
                pending.clear()
        elif kind == "result":
            ended = "failed" if d.get("is_error") or d.get("subtype") not in (None, "success") else "done"
            closed = True
            why = str(d.get("result") or last_text)
    if any(pending.values()):
        return "waiting", True
    if (pending or unread) and not closed:
        return "running", False
    if ended != "failed" and (_asked(last_text) or (plan and ended == "done")):
        return "waiting", True
    if ended == "failed" and _limited(why):
        return "waiting", True
    if ended:
        return ended, closed
    if last_text:
        return "done", False
    return ("failed" if last_user else "done"), False


def _limited(said: str) -> bool:
    """Whether a run stopped at its plan's limit, which is a wait and not a failure."""
    from .chat import LIMIT

    return bool(LIMIT.search(said))


def _codex_end(records: list[dict]) -> tuple[str, bool]:
    """How a Codex chat's latest turn ended, and whether the file holds that end."""
    last_text, last_user, ended, closed, why = "", "", "", False, ""
    pending: set[str] = set()
    unread = False
    for d in records:
        p = d.get("payload") or {}
        kind = p.get("type")
        if d.get("type") == "response_item" and kind == "message" and p.get("role") in ("user", "assistant"):
            text = "\n".join(b.get("text", "") for b in p.get("content") or [] if isinstance(b, dict)).strip()
            if p["role"] == "user" and text and not text.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md")):
                last_user, last_text, ended, closed = text, "", "", False
                unread = not text.startswith(QUIET)
                pending.clear()
            elif p["role"] == "assistant" and text:
                last_text, ended, closed, unread = text, "", False, False
        elif d.get("type") == "response_item" and kind in ("function_call", "custom_tool_call"):
            pending.add(str(p.get("call_id") or ""))
            unread = False
        elif d.get("type") == "response_item" and kind in ("function_call_output", "custom_tool_call_output"):
            pending.discard(str(p.get("call_id") or ""))
            unread = True
        elif d.get("type") == "event_msg" and kind == "turn_aborted":
            pending.clear()
            unread = False
        elif d.get("type") == "event_msg" and kind == "task_complete":
            ended, closed, why = ("failed" if p.get("error") else "done"), True, str(p.get("error"))
        elif d.get("type") in ("turn.failed", "error") or kind in ("turn.failed", "error"):
            ended, closed, why = "failed", True, str(d)
    if (pending or unread) and not closed:
        return "running", False
    if ended != "failed" and _asked(last_text):
        return "waiting", True
    if ended == "failed" and _limited(why):
        return "waiting", True
    if ended:
        return ended, closed
    if last_text:
        return "done", False
    return ("failed" if last_user else "done"), False


def _state(ended: str, closed: bool, at: float) -> str:
    """Whether a thread is running, finished, failed, or waiting for an answer."""
    if ended == "waiting" or closed:
        return ended
    if ended == "running":
        return "live" if time.time() - at < STUCK else "failed"
    return ended


def state(path: Path, tool: str, at: float) -> str:
    """Whether a thread is running, finished, failed, or waiting for an answer."""
    return _state(*_ending(path, tool), at)


def projects(days: int | None = 60) -> list[dict]:
    """Project folders with their chats, most recently used first. A chat the person moved is listed where they
    put it. A folder where only scripts ran an agent is not a project, unless the person added it."""
    by: dict[str, list] = {}
    found = chats(days)
    if days is not None:  # a pinned thread stays listed however old it is
        seen = {c["id"] for c in found}
        for chat_id, m in marks().items():
            if m.get("pinned") and not m.get("archived") and chat_id not in seen and (p := _file(chat_id)):
                if (h := _head(p, chat_id.partition(":")[0])) and _project(h["cwd"]):
                    found.append(_rename_handed({**h, **m}))
        found.sort(key=lambda c: -c["time"])
        _save_heads()
    for c in found:
        by.setdefault(moved if (moved := c.get("project")) and Path(moved).is_dir() else _home_of(c["cwd"]), []).append(c)
    try:
        ticketed = {t["project"] for t in tickets.all_tickets()}
    except SystemExit:
        ticketed = set()  # a damaged tickets file still lists the other projects
    folders = _added() | ticketed
    by = {path: cs for path, cs in by.items() if path in folders or path == str(CHATS)
          or any(not c.get("script") or c.get("pinned") or c.get("project") for c in cs)}
    for folder in sorted(folders - by.keys()):
        if Path(folder).is_dir():
            by[folder] = []
    return [{"path": path, "name": Path(path).name, "time": cs[0]["time"] if cs else 0,
             "chats": cs, "synced": _synced(Path(path))} for path, cs in by.items()]


def chat(chat_id: str, since: float = 0) -> dict:
    """One chat in full: each request with the agent's replies and the tools it used.
    A file that has not changed after `since` is not read again."""
    tool = chat_id.partition(":")[0]
    if not (p := _file(chat_id)):
        return {"id": chat_id, "turns": []}
    st = p.stat()
    changed = st.st_mtime  # taken before reading, so a write during the read is seen next time
    if changed <= since:
        return {"id": chat_id, "time": changed, "same": True}
    key = (str(p), changed, st.st_size)
    if key not in _chats:
        turns = _codex_turns(p) if tool == "codex" else _claude_turns(p)
        (_attach_codex_helpers if tool == "codex" else _attach_claude_helpers)(p, turns)
        _chats[key] = {"turns": turns, **noticed(p.stem[-36:] if tool == "codex" else p.stem)}
        if len(_chats) > 32:
            _chats.pop(next(iter(_chats)))
    return {"id": chat_id, "tool": tool, "time": changed, **_chats[key], **_rename_handed(marks().get(chat_id, {}))}


def _plain(v) -> str:
    """One tool input as a short line of text."""
    if isinstance(v, str):
        return v
    if isinstance(v, dict):
        for key in ("command", "cmd", "file_path", "path", "pattern", "query", "url", "description"):
            if v.get(key):
                return _plain(v[key])
        return " ".join(_plain(x) for x in v.values() if x not in (None, "", [], {}))
    if isinstance(v, list):
        return " ".join(_plain(x) for x in v)
    return "" if v is None else str(v)


def markdown(chat_id: str) -> dict:
    """A thread as a Markdown file: each request, the tools that ran, and the reply as it was written."""
    if not _file(chat_id):
        raise ValueError(f"no such chat: {chat_id}")
    c = chat(chat_id)
    turns = c.get("turns") or []
    title = (c.get("title") or (turns[0]["request"] if turns else "") or "Thread").splitlines()[0][:80]
    who = {"codex": "Codex", "grok": "Grok Build"}.get(c.get("tool"), "Claude")
    lines = [f"# {title}", ""]
    for t in turns:
        lines += ["## You", "", t.get("request") or "", ""]
        steps = t.get("steps") or []
        last = next((i for i in range(len(steps) - 1, -1, -1) if steps[i].get("t") == "text"), -1)
        work = [s for i, s in enumerate(steps) if i != last]
        reply = steps[last]["text"] if last >= 0 else ""
        if work:
            lines += [f"## {who}", "", "Work:", ""]
            for s in work:
                if s.get("t") == "tool":
                    bit = _plain(s.get("input")).splitlines()[0][:160] if s.get("input") else ""
                    lines.append(f"- {s.get('name') or 'tool'}{': ' + bit if bit else ''}")
                    if s.get("out"):
                        lines += ["", "```", str(s["out"]).rstrip(), "```", ""]
                elif s.get("text"):
                    lines += [s["text"], ""]
            if lines[-1] != "":
                lines.append("")
        if reply:
            if not work:
                lines += [f"## {who}", ""]
            lines += [reply, ""]
    name = re.sub(r"[^\w.-]+", "-", title).strip("-") or "thread"
    return {"markdown": "\n".join(lines).rstrip() + "\n", "name": f"{name}.md"}


DECIDED = re.compile(r"\b(decided|decision|chose|chosen|going with|went with|settled on|agreed|instead of|switched to|we will use|i will use|will keep)\b", re.IGNORECASE)
NEXT = re.compile(r"^\W*(next( steps?)?|to ?do|remaining|still to do|left to do|follow[- ]ups?)\b", re.IGNORECASE)
EDITS = ("Edit", "Write", "MultiEdit", "NotebookEdit", "patch", "edit", "write", "create_file", "str_replace")


def _sentences(text: str) -> list[str]:
    return [x.strip(" -*•\t") for x in re.split(r"(?<=[.!?])\s+|\n+", text or "") if x.strip(" -*•\t")]


def _touched(steps: list) -> list[str]:
    """The files a reply's tools wrote, from their inputs."""
    out = []
    for s in steps:
        if s.get("t") != "tool" or s.get("name") not in EDITS or not isinstance(s.get("input"), dict):
            continue
        i = s["input"]
        out += [str(f) for f in (i.get("files") or [])] + [str(i[k]) for k in ("file_path", "path", "notebook_path") if i.get(k)]
    return out


def checkpoint(chat_id: str, changed: list[str] | None = None) -> dict:
    """A short summary of where a thread stands: its goal, the decisions its replies state, the files
    it touched and the next steps its last reply lists. Raises ValueError for an empty thread."""
    from . import chat as chatm

    c = chat(chat_id)
    turns = c.get("turns") or []
    if not turns:
        raise ValueError(f"nothing to sum up: {chat_id}")
    goal = (c.get("title") or turns[0].get("request") or "").strip().splitlines()
    decisions, files, steps = [], [], []
    for t in turns:
        for s in t.get("steps") or []:
            if s.get("t") == "text":
                decisions += [x[:200] for x in _sentences(s.get("text")) if DECIDED.search(x)]
        files += _touched(t.get("steps") or [])
    cwd = next((t.get("cwd") for t in turns if t.get("cwd")), "")
    files = [f[len(cwd) + 1:] if cwd and f.startswith(cwd + "/") else f for f in files]
    if changed is None:
        try:
            changed = [x["path"] for x in chatm.changes(cwd)["files"]] if cwd and Path(cwd).is_dir() else []
        except (OSError, ValueError):
            changed = []
    files += changed
    last = turns[-1]
    reply = next((s.get("text") or "" for s in reversed(last.get("steps") or []) if s.get("t") == "text"), "")
    listing = False
    for line in reply.splitlines():
        if NEXT.match(line):
            listing = True
            if rest := line.split(":", 1)[1].strip() if ":" in line else "":
                steps.append(rest[:200])
        elif listing and re.match(r"^\s*([-*•]|\d+[.)])\s+", line):
            steps.append(re.sub(r"^\s*([-*•]|\d+[.)])\s+", "", line).strip()[:200])
        elif listing and line.strip():
            listing = False
    if not steps and (asked := (last.get("request") or "").strip().splitlines()):
        steps.append(f"Carry on from the last request: {asked[0][:160]}" if reply else f"Answer the last request: {asked[0][:160]}")
    once = lambda xs: list(dict.fromkeys(xs))
    return {"goal": goal[0][:200] if goal else "", "decisions": once(decisions)[-8:], "files": once(files)[:30],
            "next": once(steps)[:8], "turns": len(turns), "at": int(time.time())}


FULL = 85  # percent of the context window above which a thread keeps a checkpoint, as the meter warns


def nearly_full(tokens: dict) -> bool:
    """Whether a reply's tokens left the model's context window above FULL percent."""
    window = int(tokens.get("window") or 0)
    return bool(window) and 100 * int(tokens.get("context") or 0) > FULL * window


def save_checkpoint(chat_id: str) -> dict:
    """Works out the thread's checkpoint and keeps it with the thread's mark."""
    made = checkpoint(chat_id)
    update_mark(chat_id, {"checkpoint": made})
    return made


def saved_checkpoint(chat_id: str) -> dict:
    """The checkpoint kept with a thread, or an empty one."""
    return marks(internal=True).get(chat_id, {}).get("checkpoint") or {}


def checkpoint_lines(cp: dict) -> list[str]:
    """A checkpoint as plain sections for the first message of the next thread."""
    out = []
    for head, key in (("Goal", "goal"), ("Decisions made", "decisions"), ("Files touched", "files"), ("Next steps", "next")):
        v = cp.get(key)
        if v:
            out += ["", f"{head}:", *([f"- {x}" for x in v] if isinstance(v, list) else [v])]
    return out


def handover(chat_id: str) -> dict:
    """The message that hands a thread to the other tool: its title, each exchange as one line,
    and the files the folder has changed. Raises ValueError when there is nothing to hand over."""
    from . import chat as chatm

    c = chat(chat_id)
    turns = c.get("turns") or []
    if not turns:
        raise ValueError(f"nothing to hand over: {chat_id}")
    who = {"codex": "Codex", "grok": "Grok Build"}.get(c.get("tool"), "Claude")
    title = (c.get("title") or turns[0]["request"] or "This thread").strip().splitlines()[0][:120]
    lines = []
    for t in turns[-40:]:  # the newest exchanges, one line each
        asked = (t.get("request") or "").strip().splitlines()
        if not asked:
            continue
        lines.append(f"You: {asked[0][:160]}")
        last = next((s for s in reversed(t.get("steps") or []) if s.get("t") == "text"), None)
        if last and (said := (last.get("text") or "").strip().splitlines()):
            lines.append(f"{who}: {said[0][:160]}")
    files = []
    cwd = next((t.get("cwd") for t in turns if t.get("cwd")), "")
    if cwd and Path(cwd).is_dir():
        try:
            files = [x["path"] for x in chatm.changes(cwd)["files"]]
        except (OSError, ValueError):
            files = []
    bits = [f"Continue the thread “{title}” here.", *checkpoint_lines(checkpoint(chat_id, files))]
    if lines:
        bits += ["", "What happened so far:", "", *lines]
    bits += ["", "Pick up where that thread left off."]
    short = f"{title[:110].rstrip()} (continued)"
    return {"text": "\n".join(bits), "title": short}


OUT = 4000  # characters of one tool's input text or output kept for the chat view


def trim(v, n: int | None = None):
    """A tool input or output made safe and small enough to show: secrets removed, long text cut."""
    n = n or OUT
    if isinstance(v, str):
        return (v[: len(v) - len(v.lstrip())] + importer.clean(v[: n * 2]))[:n]  # keeps indentation
    if isinstance(v, dict):
        return {k: trim(x, n) for k, x in list(v.items())[:40]}
    if isinstance(v, list):
        return [trim(x, n) for x in v[:200]]
    return v


def _secs(stamp) -> float:
    try:
        return datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def window_of(model: str, given: int = 0) -> int:
    """The model's context window in tokens, or 0 when it is not known."""
    if given:
        return int(given)
    m = (model or "").lower().replace("_", "-")
    if not m or m in ("opus", "sonnet", "haiku", "fable"):
        return 0
    if "gpt-5" in m or m.endswith("codex") or "-codex" in m:
        return 272_000  # Codex CLI's default window for GPT-5 and Codex models
    if "gpt-4.1" in m:
        return 1_047_576
    if "gpt-4o" in m or "gpt-4-turbo" in m:
        return 128_000
    if re.search(r"(^|-)o[134](-|$)", m):
        return 200_000
    if "claude" in m or any(x in m for x in ("opus", "sonnet", "haiku", "fable", "mythos")):
        # 4.6 and later, and the 5.x line, keep 1M tokens. Earlier Claude models keep 200k.
        return 1_000_000 if re.search(r"(?:opus|sonnet|haiku|fable|mythos)-(?:4-[6-9]|[5-9])", m) else 200_000
    return 0


def _n(u: dict, key: str) -> int:
    return int(u.get(key, 0) or 0)


def _blank() -> dict:
    return {"input": 0, "cache_write": 0, "cache_read": 0, "output": 0}


def _usage() -> dict:
    return {**_blank(), "context": 0, "hit": 0, "window": 0, "model": "", "by_model": {}}


def hit_of(read: int, total: int) -> int:
    """Cache hit percent: cache reads over every input token of the turn."""
    return (100 * read + total // 2) // total if total else 0


def claude_call(u: dict) -> dict:
    """Fresh input, cache write, cache read and output of one Claude API call."""
    return {"input": _n(u, "input_tokens"), "cache_write": _n(u, "cache_creation_input_tokens"),
            "cache_read": _n(u, "cache_read_input_tokens"), "output": _n(u, "output_tokens")}


def codex_call(u: dict) -> dict:
    """The same split for Codex, whose input_tokens already include cached and cache-write tokens."""
    cached, write, total = _n(u, "cached_input_tokens"), _n(u, "cache_write_input_tokens"), _n(u, "input_tokens")
    return {"input": max(0, total - cached - write), "cache_write": write, "cache_read": cached, "output": _n(u, "output_tokens")}


def _shift(dst: dict, src: dict, sign: int) -> None:
    for k in ("input", "cache_write", "cache_read", "output"):
        dst[k] += sign * src[k]


def apply_call(tokens: dict, call: dict, model: str, context: int, window: int = 0) -> None:
    """Adds one API call to the turn and keeps that call's context size as the turn's context."""
    _shift(tokens, call, 1)
    if model:
        slot = tokens["by_model"].setdefault(model, _blank())
        _shift(slot, call, 1)
        tokens["model"] = model
    tokens["context"] = context
    if window:
        tokens["window"] = window


def drop_call(tokens: dict, call: dict, model: str) -> None:
    """Takes back a streaming chunk's usage so a later chunk of the same message can replace it."""
    _shift(tokens, call, -1)
    slot = tokens["by_model"].get(model)
    if slot:
        _shift(slot, call, -1)
        if not any(slot.values()):
            del tokens["by_model"][model]


def _turn(time, request, cwd="", pics=()) -> dict:
    """`pics` are images inside the message itself, used when it does not list them as attached files."""
    request, listed = images.attached(request)
    return {"time": time, "end": time, "request": request, "images": listed or list(pics), "cwd": cwd, "steps": [], "tokens": _usage()}


def _add_images(step: dict, t: dict, result, stamp, shown: set) -> None:
    said = [step["input"], step.get("out", "")]
    if pics := images.of_step(said, result, t["cwd"], _secs(t["time"]), _secs(stamp), shown):
        step["images"] = pics


def _finish(out: list[dict]) -> list[dict]:
    """Adds how long each turn took, from its first to its last record, and the images its closing text names."""
    for t in out:
        a, b = _secs(t["time"]), _secs(t.pop("end"))
        t["ms"] = int((b - a) * 1000) if a and b > a else 0
        u = t["tokens"]
        total = u["input"] + u["cache_write"] + u["cache_read"]
        u["hit"] = hit_of(u["cache_read"], total)
        if not u["window"]:
            u["window"] = window_of(u["model"])
        last = next((s for s in reversed(t["steps"]) if s["t"] == "text"), None)
        if last and (pics := images.written(last["text"], t["cwd"], a, b)):
            last["images"] = pics
    return out


def hook_lines(said: str) -> set[str]:
    """The lines a session-start hook told the model, from its plain or JSON output."""
    try:
        said = json.loads(said)["hookSpecificOutput"]["additionalContext"]
    except (ValueError, KeyError, TypeError):
        pass
    lines = (importer.clean(x).strip().strip("`") for x in str(said).splitlines())
    return {x for x in lines if len(x) >= 20}  # short lines could be anyone's words


def split_setup(text: str, hooked: set[str]) -> tuple[str, str]:
    """A reply split into the hook lines it opens by repeating, with or without a code fence, and the rest."""
    lines = text.splitlines()
    key = lambda x: importer.clean(x).strip().strip("`")
    copied, found, fenced, end = [], [], False, 0
    for i, line in enumerate(lines):
        if line.strip().startswith("```"):
            if not fenced and not (i + 1 < len(lines) and key(lines[i + 1]) in hooked):
                break
            fenced = not fenced
        elif key(line) in hooked:
            found.append(line.strip().strip("`"))
        elif line.strip():
            break
        if not fenced and line.strip():
            copied, end = list(found), i + 1
    return ("\n".join(copied), "\n".join(lines[end:]).strip()) if copied else ("", text)


def _claude_turns(path: Path, sidechain: bool = False) -> list[dict]:
    """Each person message with what the agent did after it, in order: its text, thinking and tool calls
    (input, output, and for edits the changed lines). A helper's own file is all sidechain records."""
    out: list[dict] = []
    calls: dict[str, dict] = {}
    hooked: set[str] = set()  # lines from session-start hooks not yet checked against a reply
    shown: set = set()
    previous = ""
    counted: dict = {}  # last usage and model of each message id
    for line in path.open(errors="replace"):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        a = d.get("attachment") or {}
        if a.get("hookEvent") == "SessionStart":
            c = a.get("content") or ""
            hooked |= hook_lines("\n".join(map(str, c)) if isinstance(c, list) else c)
        if (d.get("isSidechain") and not sidechain) or d.get("isMeta") or d.get("type") not in ("user", "assistant"):
            continue
        msg, stamp = d.get("message") or {}, d.get("timestamp")
        content = msg.get("content")
        if d["type"] == "user":
            text = person_said(importer.clean(importer._text(content)))
            blocks = content if isinstance(content, list) else []
            pics = images.inline([b for b in blocks if isinstance(b, dict) and b.get("type") == "image"])
            if text or pics:
                out.append(_turn(stamp, text, d.get("cwd", ""), pics))
                if previous:
                    out[-1]["through"] = previous
                shown, counted = images.known(out[-1]["images"]), {}
                continue
            for b in content if isinstance(content, list) else []:
                k = calls.get(b.get("tool_use_id")) if isinstance(b, dict) and b.get("type") == "tool_result" else None
                if k is None:
                    continue
                c = b.get("content")
                k["out"] = trim(c if isinstance(c, str) else importer._text(c))
                k["error"] = bool(b.get("is_error"))
                _add_images(k, out[-1], c, stamp, shown)
                r = d.get("toolUseResult")
                if isinstance(r, dict) and r.get("structuredPatch"):
                    k["patch"] = trim([ln for h in r["structuredPatch"] for ln in [f"@@ {h.get('oldStart', '')}"] + h.get("lines", [])][:400], 400)
                if isinstance(r, dict) and r.get("agentId"):
                    k["agent"] = r["agentId"]
        elif out:
            previous = d.get("uuid") or ""
            t = out[-1]
            t["end"] = stamp or t["end"]
            for b in content if isinstance(content, list) else []:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text" and (x := importer.clean(b.get("text", ""))):
                    setup, x = split_setup(x, hooked)
                    hooked.clear()
                    if setup:
                        t["steps"].append({"t": "setup", "text": setup})
                    if x:
                        t["steps"].append({"t": "text", "text": x})
                elif b.get("type") == "thinking" and (x := importer.clean(b.get("thinking", ""))):
                    t["steps"].append({"t": "think", "text": x})
                elif b.get("type") == "tool_use":
                    name = b.get("name", "?")
                    k = {"t": "tool", "name": name, "input": trim(b.get("input") or {})}
                    if connector := chat_mcp(name):
                        k["connector"] = connector
                    if b.get("id"):
                        k["id"] = b["id"]
                    calls[b.get("id")] = k
                    t["steps"].append(k)
            if u := msg.get("usage"):
                call = claude_call(u)
                if any(call.values()):
                    model, mid = str(msg.get("model") or ""), str(msg.get("id") or "")
                    if mid and mid in counted:
                        drop_call(t["tokens"], *counted[mid])
                    apply_call(t["tokens"], call, model, call["input"] + call["cache_write"] + call["cache_read"])
                    if mid:
                        counted[mid] = (call, model)
    return _finish(out)


CMD = re.compile(r'tools\.(exec_command|apply_patch|view_image)\(\{?\s*(?:cmd|input|path)?\s*:?\s*("(?:[^"\\]|\\.)*"|`[^`]*`)')


def _codex_turns(path: Path) -> list[dict]:
    """_claude_turns() for a Codex session file. Newer files record each finished step on its own;
    older ones only hold the scripts the agent ran, so commands are read out of those."""
    out: list[dict] = []
    calls: dict[str, list] = {}
    shown: set = set()
    cwd, model = "", ""
    previous = ""
    lines = _codex_history(path) + path.read_text(errors="replace").split("\n")
    items = any('"item_completed"' in line for line in lines)
    last = None
    for line in lines:
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        p, stamp = d.get("payload") or {}, d.get("timestamp")
        kind = p.get("type")
        if d.get("type") == "event_msg" and kind == "task_complete":
            previous = p.get("turn_id") or ""
        if d.get("type") == "session_meta":
            cwd = p.get("cwd", "")
            model = p.get("model") or model
            continue
        if d.get("type") == "turn_context":
            model = p.get("model") or model
            continue
        if d.get("type") == "response_item" and kind == "message" and p.get("role") in ("user", "assistant"):
            text = "\n".join(b.get("text", "") for b in p.get("content") or [] if isinstance(b, dict))
            text = importer.clean(re.sub(r"(?m)^</?image(?: name=\[[^>]*)?>$\n?", "", text))  # Codex puts these around each image
            if p["role"] == "user":
                pics = images.inline(p.get("content"))
                if (text or pics) and not text.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md")):
                    out.append(_turn(stamp, text, cwd, pics))
                    if previous:
                        out[-1]["through"] = previous
                    previous = ""
                    shown = images.known(out[-1]["images"])
            elif out and text:
                out[-1]["steps"].append({"t": "text", "text": text})
        if not out:
            continue
        t = out[-1]
        t["end"] = stamp or t["end"]
        steps = t["steps"]
        if d.get("type") == "event_msg" and kind == "task_complete" and p.get("error"):
            steps.append({"t": "text", "text": importer.clean(p["error"].get("message", ""))})
        elif d.get("type") == "event_msg" and kind == "token_count":
            info = p.get("info") or {}
            u, total = info.get("last_token_usage"), info.get("total_token_usage")
            call = codex_call(u or {})
            if u and any(call.values()) and (total is None or total != last):  # else the same count reported again
                apply_call(t["tokens"], call, model, _n(u, "input_tokens"), _n(info, "model_context_window"))
                last = total
        elif items and d.get("type") == "event_msg" and kind == "item_completed":
            it = p.get("item") or {}
            k, had = it.get("type"), len(steps)
            if k == "CommandExecution":
                cmd = it.get("command")
                steps.append({"t": "tool", "name": "shell", "input": {"command": trim(cmd[-1] if isinstance(cmd, list) else str(cmd))},
                              "out": trim(it.get("aggregated_output") or ""), "error": str(it.get("exit_code", "0")) not in ("0", "None")})
            elif k == "FileChange":
                ch = it.get("changes") or {}
                steps.append({"t": "tool", "name": "patch", "input": {"files": list(ch)},
                              "patch": trim([ln for f, c in ch.items() for ln in [f"@@ {Path(f).name}"] + (c.get("unified_diff") or "").splitlines()
                                             if not ln.startswith("@@ -")][:400], 400)})
            elif k == "Extension":
                steps.append({"t": "tool", "name": "web search", "input": {"query": trim(it.get("query", ""))}})
            elif k == "McpToolCall":
                step = {"t": "tool", "name": it.get("tool", "?"), "input": trim(it.get("arguments") or {}),
                        "error": it.get("status") == "failed"}
                if connector := (it.get("server") or it.get("server_name") or ""):
                    step["connector"] = connector
                steps.append(step)
            elif k == "ImageView":
                steps.append({"t": "tool", "name": "view image", "input": {"path": str(it.get("path", "")).removeprefix("file://")}})
            elif k == "CollabAgentToolCall" and it.get("tool") == "spawn_agent":
                prompt = it.get("prompt") or ""
                kids = it.get("receiver_thread_ids") or []
                spawn = {"t": "tool", "name": "spawn_agent", "input": trim({"description": prompt, "prompt": prompt} if prompt else {})}
                if kids:
                    spawn["child"] = kids[0]
                steps.append(spawn)
            if len(steps) > had and it.get("id"):
                steps[-1]["id"] = it["id"]
            if len(steps) > had:
                _add_images(steps[-1], t, it.get("result"), stamp, shown)
            if k == "ImageView":  # shown even if the file is older than this turn
                seen = images.known([steps[-1]["input"]["path"]]) - shown
                shown |= seen
                if seen:
                    steps[-1]["images"] = [path for path, _ in seen]
        elif not items and d.get("type") == "response_item" and kind in ("function_call", "custom_tool_call"):
            raw = str(p.get("arguments") or p.get("input") or "")
            found = []
            for name, arg in CMD.findall(raw):
                try:
                    arg = json.loads(arg) if arg.startswith('"') else arg[1:-1]
                except json.JSONDecodeError:
                    arg = arg[1:-1]
                found.append({"t": "tool", "name": {"exec_command": "shell", "apply_patch": "patch"}.get(name, name),
                              "input": {"command" if name == "exec_command" else "patch" if name == "apply_patch" else "path": trim(arg)}})
            if not found:
                try:
                    args = json.loads(raw)
                except json.JSONDecodeError:
                    args = {"input": raw}
                if isinstance(args, dict) and isinstance(args.get("command"), list):
                    args["command"] = args["command"][-1]
                if p.get("name") not in ("wait",):
                    found = [{"t": "tool", "name": p.get("name", "?"), "input": trim(args if isinstance(args, dict) else {"input": raw})}]
            if p.get("call_id"):
                for one in found:
                    one["id"] = p["call_id"]
            steps += found
            calls[p.get("call_id")] = found
        elif not items and d.get("type") == "response_item" and kind in ("function_call_output", "custom_tool_call_output"):
            o = p.get("output")
            text = o if isinstance(o, str) else "\n".join(b.get("text", "") for b in o or [] if isinstance(b, dict))
            if found := calls.get(p.get("call_id")):
                found[-1]["out"] = trim(text)
                _add_images(found[-1], t, o, stamp, shown)
                if found[-1].get("name") == "spawn_agent":
                    try:
                        got = json.loads(text) if isinstance(text, str) else o
                    except json.JSONDecodeError:
                        got = {}
                    if isinstance(got, dict) and (got.get("agent_id") or got.get("thread_id")):
                        found[-1]["child"] = got.get("agent_id") or got.get("thread_id")
    return _finish(out)


def _tools(steps: list) -> list[dict]:
    """Every tool step, including those nested under a helper."""
    out = []
    for s in steps:
        if s.get("t") == "tool":
            out.append(s)
            out += _tools(s.get("steps") or [])
    return out


def _attach_claude_helpers(path: Path, turns: list[dict]) -> None:
    """Puts each helper's own trace under the Agent call that started it."""
    folder = path.with_suffix("") / "subagents"
    if not folder.is_dir():
        return
    traces: dict[str, list] = {}
    by_call: dict[str, list] = {}
    for trace in sorted(folder.glob("agent-*.jsonl")):
        agent = trace.stem.removeprefix("agent-")
        steps = [s for t in _claude_turns(trace, sidechain=True) for s in t["steps"]]
        traces[agent] = steps
        meta = {}
        side = trace.with_name(trace.stem + ".meta.json")
        if side.is_file():
            try:
                meta = json.loads(side.read_text())
            except (OSError, ValueError):
                meta = {}
        if call := meta.get("toolUseId"):
            by_call[call] = steps
    known = {id(s): s for t in turns for s in _tools(t["steps"])}
    for steps in traces.values():
        known.update({id(s): s for s in _tools(steps)})
    for s in known.values():
        kids = by_call.get(s.get("id")) or traces.get(s.get("agent") or "")
        if kids is not None:
            s["steps"] = kids
        s.pop("agent", None)


def _codex_file(thread: str) -> Path | None:
    """The rollout whose name ends with this thread id."""
    hits = list(importer.CODEX_ROOT.glob(f"*/*/*/*{thread}.jsonl"))
    return hits[0] if hits else None


def _codex_history(path: Path, seen: set | None = None) -> list[str]:
    """The lines a forked Codex thread took from its parent. Its own file starts after them
    and only says how far into the parent they reach."""
    seen = set() if seen is None else seen
    try:
        with path.open(errors="replace") as f:
            base = json.loads(f.readline())["payload"]["history_base"]
        thread, end = str(base["thread_id"]), int(base["end_byte_offset"])
        parent = _codex_file(thread) if thread else None
        if not parent or parent in seen:
            return []
        seen.add(parent)
        with parent.open("rb") as f:
            data = f.read(end)
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return _codex_history(parent, seen) + data.decode(errors="replace").split("\n")


def _attach_codex_helpers(path: Path, turns: list[dict], seen: set | None = None) -> None:
    """Puts each spawned Codex thread's steps under the spawn_agent call."""
    seen = seen if seen is not None else {path}
    for s in [x for t in turns for x in _tools(t["steps"])]:
        child = s.pop("child", None)
        if s.get("name") != "spawn_agent" or not child:
            continue
        other = _codex_file(str(child))
        if not other or other in seen:
            continue
        seen.add(other)
        nested = _codex_turns(other)
        _attach_codex_helpers(other, nested, seen)
        s["steps"] = [step for t in nested for step in t["steps"]]
        if not s.get("out"):
            last = next((x.get("text") for t in reversed(nested) for x in reversed(t["steps"]) if x.get("t") == "text"), "")
            if last:
                s["out"] = last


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


def _said(o: dict) -> list[str]:
    """What the person or the agent wrote in one chat-file line (Claude Code or Codex), without
    injected instructions, tool calls or tool output."""
    if o.get("isMeta") or o.get("type") not in ("user", "assistant", "response_item"):
        return []
    m = o.get("message") or o.get("payload") or {}
    content = m.get("content")
    items = [content] if isinstance(content, str) else [
        x.get("text", "") for x in content or [] if isinstance(x, dict) and x.get("type") in ("text", "input_text", "output_text")]
    return [t for t in items if t and not t.lstrip().startswith("<")]


def search(query: str, days: int | None = None, limit: int = 30) -> list[dict]:
    """Chats whose words contain the query, newest first, each with the matching passage."""
    q = query.strip().lower()
    if len(q) < 2:
        return []
    found = []
    for c in chats(days):
        path = Path(c["id"].split(":", 1)[1])
        try:
            with path.open(errors="replace") as fh:
                for line in fh:
                    if q not in line.lower():
                        continue
                    try:
                        hit = next((t for t in _said(json.loads(line)) if q in t.lower()), "")
                    except ValueError:
                        continue
                    if hit:
                        i = hit.lower().index(q)
                        found.append({**c, "snippet": " ".join(hit[max(0, i - 60): i + 90].split())})
                        break
        except OSError:
            continue
        if len(found) >= limit:
            break
    return found
