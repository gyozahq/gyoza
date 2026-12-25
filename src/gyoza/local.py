"""The person's own chats, read from where Claude Code and Codex keep them on this machine,
grouped by the project folder they ran in. Nothing leaves the machine.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import time
from datetime import datetime
from pathlib import Path

from knowledge_factory import importer
from knowledge_factory.sync import START

from . import images, tickets

ADDED = Path.home() / ".gyoza" / "projects.jsonl"
MARKS = Path.home() / ".gyoza" / "threads.json"  # names, pins and archiving, by thread id
FILES = ("CLAUDE.local.md", "AGENTS.override.md", "CLAUDE.md", "AGENTS.md")
OWN = (Path.home() / ".gyoza", Path.home() / ".knowledge-factory")  # agent workspaces, not the person's projects
TEMP = (Path("/tmp"), Path("/private/tmp"), Path("/private/var/folders"), Path("/var/folders"))


COPIES = Path.home() / ".gyoza" / "worktrees"  # threads that work in their own copy of a repo


def _project(cwd: str) -> bool:
    """A folder the person works in: it still exists and is not a temporary or agent folder."""
    f = Path(cwd)
    if COPIES in f.parents:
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


def marks() -> dict:
    """What the person set on threads: {thread id: {"title", "pinned", "archived"}}. Unset ones are left out."""
    try:
        return json.loads(MARKS.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def _file(chat_id: str) -> Path | None:
    """The chat file a thread id names, only if it is one of the tools' chat files."""
    p = Path(chat_id.partition(":")[2])
    ours = any(root in p.parents for root in (importer.ROOT, importer.CODEX_ROOT))
    return p if ours and ".." not in p.parts and p.is_file() else None


def mark(chat_id: str, **changes: str) -> dict:
    """Renames (title), pins (pinned) or archives (archived) a thread; an empty value undoes it.
    Only Gyoza's own file is written, never the chat."""
    if not _file(chat_id):
        raise ValueError(f"no such thread: {chat_id}")
    if unknown := set(changes) - {"title", "pinned", "archived"}:
        raise ValueError(f"a thread has a title, pinned and archived, not {', '.join(unknown)}")
    MARKS.parent.mkdir(parents=True, exist_ok=True)
    with MARKS.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        every = json.loads(MARKS.read_text()) if MARKS.exists() else {}  # a broken file is not written over
        one = every.pop(chat_id, {})
        for key, value in changes.items():
            one[key] = " ".join(value.split())[:120] if key == "title" else value == "on"
        if one := {k: v for k, v in one.items() if v}:
            every[chat_id] = one
        new = MARKS.with_suffix(".new")
        new.write_text(json.dumps(every, indent=1))
        os.replace(new, MARKS)
    return one


def chats(days: int | None = 60, since: float = 0) -> list[dict]:
    """Every Claude Code and Codex chat from the last `days` (None for all history), newest first.
    With `since`, only files changed after that time are opened."""
    if days is None:
        found = ([(p, "claude") for p in importer.ROOT.glob("*/*.jsonl")]
                 + [(p, "codex") for p in importer.CODEX_ROOT.glob("*/*/*/*.jsonl")])
    else:
        found = [(p, "claude") for p in importer.sessions(days)] + [(p, "codex") for p in importer.sessions(days, agent="codex")]
    out = [h for p, tool in found if p.stat().st_mtime > since and (h := _head(p, tool)) and _project(h["cwd"])]
    marked = marks()
    return sorted(({**c, **marked.get(c["id"], {})} for c in out), key=lambda c: -c["time"])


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


LIVE = 30  # seconds after its last write that a chat still counts as running


def live() -> list[dict]:
    """The chats being written right now, whoever started them."""
    return chats(1, time.time() - LIVE)


def projects(days: int | None = 60) -> list[dict]:
    """Project folders with their chats, most recently used first."""
    by: dict[str, list] = {}
    found = chats(days)
    if days is not None:  # a pinned thread stays listed however old it is
        seen = {c["id"] for c in found}
        for chat_id, m in marks().items():
            if m.get("pinned") and not m.get("archived") and chat_id not in seen and (p := _file(chat_id)):
                if (h := _head(p, chat_id.partition(":")[0])) and _project(h["cwd"]):
                    found.append({**h, **m})
        found.sort(key=lambda c: -c["time"])
    for c in found:
        by.setdefault(_home_of(c["cwd"]), []).append(c)
    folders = _added() | {t["project"] for t in tickets.all_tickets()}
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
    changed = p.stat().st_mtime  # taken before reading, so a write during the read is seen next time
    if changed <= since:
        return {"id": chat_id, "time": changed, "same": True}
    turns = _codex_turns(p) if tool == "codex" else _claude_turns(p)
    return {"id": chat_id, "tool": tool, "time": changed, "turns": turns, **noticed(p.stem[-36:] if tool == "codex" else p.stem),
            **marks().get(chat_id, {})}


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
    c = chat(chat_id)
    turns = c.get("turns") or []
    title = (c.get("title") or (turns[0]["request"] if turns else "") or "Thread").splitlines()[0][:80]
    who = "Codex" if c.get("tool") == "codex" else "Claude"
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


def pieces(turn: dict) -> list[dict]:
    """Searchable bits of one turn: the request, the reply, and each tool call or work note."""
    out = [{"where": "request", "text": turn.get("request") or "", "step": -1}]
    steps = turn.get("steps") or []
    last = next((i for i in range(len(steps) - 1, -1, -1) if steps[i].get("t") == "text"), -1)
    for i, s in enumerate(steps):
        if s.get("t") == "text" and i == last:
            out.append({"where": "reply", "text": s.get("text") or "", "step": i})
        elif s.get("t") in ("text", "think", "setup"):
            out.append({"where": "work", "text": s.get("text") or "", "step": i})
        elif s.get("t") == "tool":
            text = "\n".join(x for x in (s.get("name"), _plain(s.get("input")), s.get("out") or "",
                                         "\n".join(s.get("patch") or [])) if x)
            out.append({"where": "tool", "text": text, "step": i})
    return out


def matches(turns: list[dict], query: str) -> list[dict]:
    """Every occurrence of `query` in a loaded thread, including turns and tool calls the page has not drawn."""
    q = query.strip().lower()
    if not q:
        return []
    found = []
    for n, turn in enumerate(turns):
        for bit in pieces(turn):
            hay, start = bit["text"].lower(), 0
            while (i := hay.find(q, start)) >= 0:
                found.append({"turn": n, "where": bit["where"], "step": bit["step"], "at": i})
                start = i + len(q)
    return found


OUT = 4000  # characters of one tool's input text or output kept for the chat view


def trim(v, n: int = OUT):
    """A tool input or output made safe and small enough to show: secrets removed, long text cut."""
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


def _turn(time, request, cwd="", pics=()) -> dict:
    """`pics` are images inside the message itself, used when it does not list them as attached files."""
    request, listed = images.attached(request)
    return {"time": time, "end": time, "request": request, "images": listed or list(pics), "cwd": cwd, "steps": [], "tokens": 0, "cached": 0, "out": 0}


def _add_images(step: dict, t: dict, result, stamp, shown: set) -> None:
    said = [step["input"], step.get("out", "")]
    if pics := images.of_step(said, result, t["cwd"], _secs(t["time"]), _secs(stamp), shown):
        step["images"] = pics


def _finish(out: list[dict]) -> list[dict]:
    """Adds how long each turn took, from its first to its last record, and the images its closing text names."""
    for t in out:
        a, b = _secs(t["time"]), _secs(t.pop("end"))
        t["ms"] = int((b - a) * 1000) if a and b > a else 0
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


def _claude_turns(path: Path) -> list[dict]:
    """Each person message with what the agent did after it, in order: its text, thinking and tool calls
    (input, output, and for edits the changed lines)."""
    out: list[dict] = []
    calls: dict[str, dict] = {}
    hooked: set[str] = set()  # lines from session-start hooks not yet checked against a reply
    shown: set = set()
    counted: dict = {}  # by message id
    for line in path.open(errors="replace"):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        a = d.get("attachment") or {}
        if a.get("hookEvent") == "SessionStart":
            c = a.get("content") or ""
            hooked |= hook_lines("\n".join(map(str, c)) if isinstance(c, list) else c)
        if d.get("isSidechain") or d.get("isMeta") or d.get("type") not in ("user", "assistant"):
            continue
        msg, stamp = d.get("message") or {}, d.get("timestamp")
        content = msg.get("content")
        if d["type"] == "user":
            text = importer.clean(importer._text(content))
            blocks = content if isinstance(content, list) else []
            pics = images.inline([b for b in blocks if isinstance(b, dict) and b.get("type") == "image"])
            if (text or pics) and not text.startswith(("<command-", "<local-command", "Caveat:")):
                out.append(_turn(stamp, text, d.get("cwd", ""), pics))
                shown = images.known(out[-1]["images"])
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
        elif out:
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
                    k = {"t": "tool", "name": b.get("name", "?"), "input": trim(b.get("input") or {})}
                    calls[b.get("id")] = k
                    t["steps"].append(k)
            if u := msg.get("usage"):
                n = lambda k: int(u.get(k, 0) or 0)  # noqa: E731
                now = (n("input_tokens") + n("cache_creation_input_tokens") + n("output_tokens"), n("cache_read_input_tokens"), n("output_tokens"))
                # Each block of a reply is its own line with the same counts, so a call is counted once.
                before = counted.get(msg.get("id"), (0, 0, 0))
                if msg.get("id"):
                    counted[msg["id"]] = now
                for key, a, b in zip(("tokens", "cached", "out"), now, before):
                    t[key] += a - b
    return _finish(out)


CMD = re.compile(r'tools\.(exec_command|apply_patch|view_image)\(\{?\s*(?:cmd|input|path)?\s*:?\s*("(?:[^"\\]|\\.)*"|`[^`]*`)')


def _codex_turns(path: Path) -> list[dict]:
    """_claude_turns() for a Codex session file. Newer files record each finished step on its own;
    older ones only hold the scripts the agent ran, so commands are read out of those."""
    out: list[dict] = []
    calls: dict[str, list] = {}
    shown: set = set()
    cwd = ""
    items = '"item_completed"' in path.read_text(errors="replace")
    last = None
    for line in path.open(errors="replace"):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        p, stamp = d.get("payload") or {}, d.get("timestamp")
        kind = p.get("type")
        if d.get("type") == "session_meta":
            cwd = p.get("cwd", "")
            continue
        if d.get("type") == "response_item" and kind == "message" and p.get("role") in ("user", "assistant"):
            text = "\n".join(b.get("text", "") for b in p.get("content") or [] if isinstance(b, dict))
            text = importer.clean(re.sub(r"(?m)^</?image(?: name=\[[^>]*)?>$\n?", "", text))  # Codex puts these around each image
            if p["role"] == "user":
                pics = images.inline(p.get("content"))
                if (text or pics) and not text.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md")):
                    out.append(_turn(stamp, text, cwd, pics))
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
            if u and (total is None or total != last):  # else the same count reported again
                last, cached, made = total, int(u.get("cached_input_tokens", 0)), int(u.get("output_tokens", 0))
                t["tokens"] += int(u.get("input_tokens", 0)) - cached + made
                t["cached"] += cached
                t["out"] += made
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
                steps.append({"t": "tool", "name": it.get("tool", "?"), "input": trim(it.get("arguments") or {}),
                              "error": it.get("status") == "failed"})
            elif k == "ImageView":
                steps.append({"t": "tool", "name": "view image", "input": {"path": str(it.get("path", "")).removeprefix("file://")}})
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
            steps += found
            calls[p.get("call_id")] = found
        elif not items and d.get("type") == "response_item" and kind in ("function_call_output", "custom_tool_call_output"):
            o = p.get("output")
            text = o if isinstance(o, str) else "\n".join(b.get("text", "") for b in o or [] if isinstance(b, dict))
            if found := calls.get(p.get("call_id")):
                found[-1]["out"] = trim(text)
                _add_images(found[-1], t, o, stamp, shown)
    return _finish(out)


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
