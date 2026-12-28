"""Tokens and cost from the chat files on this machine, persistent agents' usage, and ticket runs.
The same report as app/src-tauri/src/usage.rs; change both together.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from knowledge_factory import importer

from . import grok, tickets

HOME = Path.home()
TEMP = ("/tmp", "/private/tmp", "/private/var/folders", "/var/folders")
CLASH = "into this branch left conflicts"
KNOWLEDGE = ("<!-- knowledge-factory:start -->", "<!-- knowledge-factory:end -->")
LIMIT = re.compile(r"(?i)hit your [^.]*\blimit|usage limit reached|out of (usage )?credits")
IMAGE_TAG = re.compile(r"(?m)^</?image(?: name=\[[^>]*)?>$\n?")
ESCAPE = re.compile(r"\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[dD][89a-fA-F][0-9a-fA-F]{2}|\\.")

# List prices in US dollars per million tokens: model, input, 5 minute cache write, 1 hour cache write,
# cache read, output. The same table as usage.rs.
PRICES = {
    "claude-fable-5-2": (8.0, 10.0, 16.0, 0.20, 40.0),
    "claude-fable-5-1": (10.0, 12.5, 20.0, 0.25, 50.0),
    "claude-fable-5": (10.0, 12.5, 20.0, 1.0, 50.0),
    "claude-opus-5-6": (4.0, 5.0, 8.0, 0.20, 20.0),
    "claude-opus-5-5": (4.0, 5.0, 8.0, 0.20, 20.0),
    "claude-opus-5": (5.0, 6.25, 10.0, 0.50, 25.0),
    "claude-opus-4-8": (5.0, 6.25, 10.0, 0.50, 25.0),
    "claude-sonnet-5-6": (2.0, 2.5, 4.0, 0.10, 10.0),
    "claude-sonnet-5-5": (2.0, 2.5, 4.0, 0.10, 10.0),
    "claude-sonnet-5": (2.0, 2.5, 4.0, 0.20, 10.0),
    "claude-haiku-5-5": (0.10, 0.125, 0.20, 0.01, 0.50),
    "claude-haiku-4-5": (1.0, 1.25, 2.0, 0.10, 5.0),
    "gpt-6.3-astra": (8.0, 10.0, 10.0, 0.40, 40.0),
    "gpt-6.2-astra": (8.0, 10.0, 10.0, 0.40, 40.0),
    "gpt-6.2-sol": (2.0, 2.5, 2.5, 0.10, 10.0),
    "gpt-6.1-sol": (2.0, 2.5, 2.5, 0.10, 10.0),
    "gpt-6.1-terra": (1.0, 1.25, 1.25, 0.05, 5.0),
    "gpt-6-astra": (10.0, 12.5, 12.5, 1.0, 50.0),
    "gpt-6-sol": (2.0, 2.5, 2.5, 0.20, 10.0),
    "gpt-6-luna": (0.10, 0.125, 0.125, 0.01, 0.50),
    "gpt-5.6-sol": (5.0, 6.25, 6.25, 0.50, 30.0),
    "gpt-5.6-terra": (2.0, 2.5, 2.5, 0.20, 12.0),
    "gpt-5.6-luna": (0.20, 0.25, 0.25, 0.02, 1.20),
    "gpt-5.5": (5.0, 5.0, 5.0, 0.50, 30.0),
    "gpt-5.3-codex": (1.75, 1.75, 1.75, 0.175, 14.0),
}


def _n(v) -> int:
    """A JSON integer, as Rust's as_i64 reads it."""
    return v if isinstance(v, int) and not isinstance(v, bool) else 0


def _text(v) -> str:
    return v if isinstance(v, str) else ""


def _list(v) -> list:
    return v if isinstance(v, list) else []


def _yes(v) -> bool:
    return v is True


def _get(v, key: str):
    return v.get(key) if isinstance(v, dict) else None


def _record(line: str):
    """One JSONL line, repairing a lone surrogate half left where a tool cut an emoji."""
    line = ESCAPE.sub(lambda m: r"\ufffd" if len(m.group(0)) == 6 else m.group(0), line)
    try:
        return json.loads(line)
    except (ValueError, TypeError):
        return None


def _seconds(stamp) -> float:
    if not isinstance(stamp, str):
        return 0.0
    try:
        at = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        if at.tzinfo is None:
            return 0.0
        delta = at.astimezone(timezone.utc) - datetime(1970, 1, 1, tzinfo=timezone.utc)
        return ((delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds) / 1e6
    except ValueError:
        return 0.0


def _at(d) -> float:
    return _seconds(_get(d, "timestamp"))


def _claude_text(content) -> str:
    if isinstance(content, str):
        return content
    return "\n".join(_text(_get(b, "text")) for b in _list(content) if _get(b, "type") == "text")


def _codex_text(content) -> str:
    return "\n".join(_text(_get(b, "text")) for b in _list(content) if isinstance(b, dict))


def _claude_request(content) -> str | None:
    said = importer.clean(_claude_text(content))
    if said.startswith("<command-"):
        from . import local

        return local.command_said(said) or None
    if not said or said.startswith(("<local-command", "Caveat:")):
        return None
    return said


def _codex_request(message) -> str | None:
    said = importer.clean(IMAGE_TAG.sub("", _codex_text(_get(message, "content"))))
    if not said or said.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md")):
        return None
    return said


class Tokens:
    __slots__ = ("input", "read", "write5m", "write1h", "output", "thinking")

    def __init__(self, input=0, read=0, write5m=0, write1h=0, output=0, thinking=0):
        self.input, self.read, self.write5m, self.write1h, self.output, self.thinking = input, read, write5m, write1h, output, thinking

    @classmethod
    def claude(cls, u) -> Tokens:
        hour = _n(_get(_get(u, "cache_creation"), "ephemeral_1h_input_tokens"))
        return cls(
            input=_n(_get(u, "input_tokens")),
            read=_n(_get(u, "cache_read_input_tokens")),
            write5m=_n(_get(u, "cache_creation_input_tokens")) - hour,
            write1h=hour,
            output=_n(_get(u, "output_tokens")),
            thinking=_n(_get(_get(u, "output_tokens_details"), "thinking_tokens")),
        )

    @classmethod
    def codex(cls, u) -> Tokens:
        read, write = _n(_get(u, "cached_input_tokens")), _n(_get(u, "cache_write_input_tokens"))
        return cls(
            input=_n(_get(u, "input_tokens")) - read - write,
            read=read,
            write5m=write,
            write1h=0,
            output=_n(_get(u, "output_tokens")),
            thinking=_n(_get(u, "reasoning_output_tokens")),
        )

    def prompt(self) -> int:
        return self.input + self.read + self.write5m + self.write1h


def _rated(model: str, t: Tokens, prompt: int):
    name = model.split("[", 1)[0]
    base, dash, date = name.rpartition("-")
    if dash and len(date) == 8 and date.isascii() and date.isdigit():
        name = base
    p = PRICES.get(name)
    if p is None:
        return None
    p = list(p)
    if name == "claude-haiku-5-5" and prompt > 100_000:
        p = [x * 5.0 for x in p]
    elif name.startswith("gpt-") and name != "gpt-5.3-codex" and prompt > 272_000:
        p = [p[0] * 2.0, p[1] * 2.0, p[2] * 2.0, p[3] * 2.0, p[4] * 1.5]
    m = lambda tokens, rate: tokens * rate / 1e6  # noqa: E731
    cost = m(t.input, p[0]) + m(t.write5m, p[1]) + m(t.write1h, p[2]) + m(t.read, p[3]) + m(t.output, p[4])
    return cost, m(t.read, p[0] - p[3])


class Call:
    __slots__ = ("key", "at", "model", "t", "limit", "clash", "summed")

    def __init__(self, key, at, model, t, limit=False, clash=False, summed=False):
        self.key, self.at, self.model, self.t = key, at, model, t
        self.limit, self.clash, self.summed = limit, clash, summed

    def price(self):
        return _rated(self.model, self.t, 0 if self.summed else self.t.prompt())


class Start:
    __slots__ = ("at", "tokens", "parts")

    def __init__(self, at, tokens, parts):
        self.at, self.tokens, self.parts = at, tokens, parts


class FileUse:
    def __init__(self):
        self.cwd = ""
        self.calls: list[Call] = []
        self.start: Start | None = None
        self.plan = None


def _size(v) -> int:
    if isinstance(v, str):
        return len(v.encode())
    if isinstance(v, list):
        return sum(len(x.encode()) for x in v if isinstance(x, str))
    return 0


def _loaded(parts: dict, a) -> None:
    size = _size
    add = lambda name, n: parts.__setitem__(name, parts.get(name, 0) + n)  # noqa: E731
    kind = _text(_get(a, "type"))
    if kind == "instructions":
        for f in _list(_get(a, "files")):
            path, text = _text(_get(f, "path")), _text(_get(f, "content"))
            block = len(text.split(KNOWLEDGE[0], 1)[1].split(KNOWLEDGE[1], 1)[0].encode()) if KNOWLEDGE[0] in text else 0
            add("Knowledge block", block)
            add("Your rules" if "/.claude/rules/" in path else "CLAUDE.md, AGENTS.md and memory", len(text.encode()) - block)
    elif kind == "skill_listing":
        add("Skills list", size(_get(a, "content")))
    elif kind == "mcp_instructions_delta":
        add("Connector instructions", size(_get(a, "addedBlocks")))
    elif kind == "deferred_tools_delta":
        add("Tool names", size(_get(a, "addedLines")))
    elif kind == "agent_listing_delta":
        add("Helper agent list", size(_get(a, "addedLines")))
    elif kind == "hook_additional_context":
        add("Hook messages", size(_get(a, "content")))


def _claude_file(text: str, sub: bool) -> FileUse:
    out = FileUse()
    seen: dict = {}
    turn, clash = 0, False
    parts: dict = {}
    for line in text.splitlines():
        user = '"type":"user"' in line and '"type":"tool_result"' not in line
        early = not out.calls and '"type":"attachment"' in line
        if not (user or early or '"type":"assistant"' in line or (not out.cwd and '"cwd"' in line)):
            continue
        d = _record(line)
        if d is None:
            continue
        if not out.cwd:
            out.cwd = _text(_get(d, "cwd"))
        kind = _text(_get(d, "type"))
        if kind == "attachment" and not out.calls:
            _loaded(parts, _get(d, "attachment"))
        elif kind == "user" and not _yes(_get(d, "isMeta")):
            said = _claude_request(_get(_get(d, "message"), "content"))
            if said is not None:
                turn = len(out.calls)
                clash = said.startswith("Bringing ") and CLASH in said
        elif kind == "assistant":
            msg = _get(d, "message")
            if _get(d, "error") == "rate_limit":
                for c in out.calls[turn:]:
                    c.limit = True
                out.plan = (_at(d), _get(d, "quotaLimits"))
            t = Tokens.claude(_get(msg, "usage"))
            if _get(msg, "model") == "<synthetic>" or (t.prompt() == 0 and t.output == 0):
                continue
            mid = _get(msg, "id")
            key = ("id", mid, _text(_get(d, "requestId"))) if isinstance(mid, str) else ("line", line)
            if key in seen:
                i = seen[key]
                if t.output > out.calls[i].t.output:
                    out.calls[i].t = t
                continue
            if out.start is None and not sub and not _yes(_get(d, "isSidechain")):
                out.start = Start(_at(d), t.prompt(), parts)
                parts = {}
            seen[key] = len(out.calls)
            out.calls.append(Call(key, _at(d), _text(_get(msg, "model")), t, clash=clash))
    return out


def _codex_file(text: str, session: str) -> FileUse:
    out = FileUse()
    model, turn, clash, last = "", 0, False, None
    keys = ("session_meta", "turn_context", "token_count", "task_complete", '"role":"user"')
    for line in text.splitlines():
        if not any(k in line for k in keys):
            continue
        d = _record(line)
        if d is None:
            continue
        p, group = _get(d, "payload"), _text(_get(d, "type"))
        ptype = _text(_get(p, "type"))
        if group == "session_meta":
            out.cwd = _text(_get(p, "cwd"))
        elif group == "turn_context":
            model = _text(_get(p, "model"))
        elif group == "response_item" and ptype == "message" and _get(p, "role") == "user":
            said = _codex_request(p)
            if said is not None:
                turn = len(out.calls)
                clash = said.startswith("Bringing ") and CLASH in said
        elif group == "event_msg" and ptype == "task_complete":
            message = _get(_get(p, "error"), "message")
            if LIMIT.search(message if isinstance(message, str) else ""):
                for c in out.calls[turn:]:
                    c.limit = True
        elif group == "event_msg" and ptype == "token_count":
            if _get(_get(p, "rate_limits"), "primary") is not None:
                out.plan = (_at(d), _get(p, "rate_limits"))
            info = _get(p, "info")
            usage, total = _get(info, "last_token_usage"), _get(info, "total_token_usage")
            if usage is None or (total is not None and total == last):
                continue
            last = total
            key = ("codex", session, line)
            t = Tokens.codex(usage)
            if out.start is None:
                out.start = Start(_at(d), t.prompt(), {})
            out.calls.append(Call(key, _at(d), model, t, clash=clash))
    return out


def _all_files(root: Path) -> list[Path]:
    out: list[Path] = []
    try:
        entries = list(os.scandir(root))
    except OSError:
        return out
    for e in entries:
        try:
            is_dir = e.is_dir(follow_symlinks=False)
        except OSError:
            continue
        p = Path(e.path)
        if is_dir:
            out.extend(_all_files(p))
        elif p.suffix == ".jsonl":
            out.append(p)
    return out


def _chat_of(path: Path) -> tuple[Path, bool]:
    for a in (path, *path.parents):
        if a.name == "subagents":
            return a.parent.with_suffix(".jsonl"), True
    return path, False


def _agent_calls(home: Path) -> list[tuple[str, str, str, Call]]:
    out = []
    root = home / ".gyoza/agents"
    try:
        dirs = sorted(root.iterdir())
    except OSError:
        return out
    for d in dirs:
        try:
            text = (d / "usage.jsonl").read_text()
        except (OSError, UnicodeDecodeError):
            continue
        name = d.name
        try:
            cfg = json.loads((d / "agent.json").read_text())
        except (OSError, ValueError):
            cfg = None
        folder = _text(_get(cfg, "project")) or str(d / "workspace")
        for line in text.splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            kind = "codex" if _get(row, "tool") == "codex" else "claude"
            t = Tokens.codex(_get(row, "usage")) if kind == "codex" else Tokens.claude(_get(row, "usage"))
            at = _get(row, "at")
            at = float(at) if isinstance(at, (int, float)) and not isinstance(at, bool) else 0.0
            out.append((name, folder, kind, Call(0, at, _text(_get(row, "model")), t, summed=True)))
    return out


def _under(folder: Path, base: Path) -> bool:
    return folder == base or base in folder.parents


def _project(folder: str, home: Path) -> bool:
    if not folder:
        return False
    f = Path(folder)
    copies = home / ".gyoza/worktrees"
    skip = any(_under(f, o) for o in (home / ".gyoza", home / ".knowledge-factory")) or any(_under(f, Path(t)) for t in TEMP)
    loose = f == home / ".gyoza/chats"
    copy = _under(f, copies) and f != copies
    return (not skip or loose or copy) and f.is_dir()


def _home_of(cwd: str, home: Path) -> str:
    copies = home / ".gyoza/worktrees"
    if cwd and _under(Path(cwd), copies) and Path(cwd) != copies:
        from . import git

        repo = git.main_repo(cwd)
        return str(repo) if repo else cwd
    return cwd


def _copied(home: Path, codex_root: Path) -> set[str]:
    try:
        saved = json.loads((codex_root.parent / "external_agent_session_imports.json").read_text())
    except (OSError, ValueError):
        return set()
    left, ids = [saved], set()
    while left:
        v = left.pop()
        if isinstance(v, dict):
            tid, source = v.get("imported_thread_id"), v.get("source_path")
            if isinstance(tid, str) and isinstance(source, str) and Path(source).is_file():
                ids.add(tid)
            left.extend(v.values())
        elif isinstance(v, list):
            left.extend(v)
    return ids


def _is_copied(path: Path, copied: set[str]) -> bool:
    stem = path.stem
    return stem[-36:] in copied


class Sum:
    __slots__ = ("total", "input", "read", "write", "output", "thinking", "cost", "saved", "calls")

    def __init__(self):
        self.total = self.input = self.read = self.write = self.output = self.thinking = self.calls = 0
        self.cost = self.saved = 0.0

    def add(self, c: Call) -> None:
        t = c.t
        cost, saved = c.price() or (0.0, 0.0)
        self.total += t.prompt() + t.output
        self.input += t.input
        self.read += t.read
        self.write += t.write5m + t.write1h
        self.output += t.output
        self.thinking += t.thinking
        self.cost += cost
        self.saved += saved
        self.calls += 1

    def json(self) -> dict:
        return {"total": self.total, "input": self.input, "read": self.read, "write": self.write,
                "output": self.output, "thinking": self.thinking, "cost": self.cost, "saved": self.saved, "calls": self.calls}


def _limits(codex_plan, claude_plan) -> list[dict]:
    out = []
    if codex_plan is not None:
        seen, r = codex_plan
        for w in (_get(r, "primary"), _get(r, "secondary")):
            if w is not None:
                out.append({"tool": "codex", "minutes": _get(w, "window_minutes"), "used": _get(w, "used_percent"),
                            "resets": _get(w, "resets_at"), "seen": seen})
    if claude_plan is not None:
        seen, q = claude_plan
        kind = _text(_get(q, "rateLimitType"))
        minutes = 300 if kind == "five_hour" else 10080 if kind.startswith("seven_day") else 0
        out.append({"tool": "claude", "minutes": minutes, "used": None, "resets": _get(q, "resetsAt"), "seen": seen})
    return out


def _runs(all_tickets: list[dict], since: float, until: float, tool: str) -> dict[str, list[int]]:
    out: dict[str, list[int]] = {}
    for t in all_tickets:
        runs = t.get("runs") if isinstance(t, dict) else None
        for r in _list(runs):
            at = _get(r, "at")
            when = float(at) if isinstance(at, (int, float)) and not isinstance(at, bool) else 0.0
            if when < since or when >= until or not (not tool or _get(r, "agent") == tool):
                continue
            used = _n(_get(r, "in")) + _n(_get(r, "out"))

            def count(name: str) -> None:
                n = out.setdefault(name, [0, 0])
                n[0], n[1] = n[0] + 1, n[1] + used

            count("resumed" if _yes(_get(r, "resumed")) else "new")
            if _yes(_get(r, "limit")):
                count("limit")
            elif _yes(_get(r, "failed")):
                count("failed")
    return dict(sorted(out.items()))


def report(since: float, until: float, project: str = "", tool: str = "") -> dict:
    """Usage between two times, for one project and one agent or, when empty, all of them."""
    every = tickets.all_tickets()
    files: list[tuple[str, Path]] = []
    for kind, root in (("claude", importer.ROOT), ("codex", importer.CODEX_ROOT), ("grok", grok.ROOT)):
        for p in _all_files(root):
            try:
                if p.stat().st_mtime >= since:
                    files.append((kind, p))
            except OSError:
                continue
    files.sort(key=lambda x: (x[0], x[1].parts))
    read: list[tuple[str, Path, FileUse]] = []
    for kind, path in files:
        try:
            text = path.read_text(errors="replace")
            sub = _chat_of(path)[1]
            found = _codex_file(text, str(path)) if kind == "codex" else _claude_file(text, sub)
        except OSError:
            continue
        read.append((kind, path, found))

    homes: dict[str, str] = {}
    projects: set[str] = set()
    seen: dict = {}
    recorded = _agent_calls(HOME)
    calls: list[tuple[str, str, str, Call]] = []
    codex_plan = claude_plan = None
    starts: dict[str, list] = {}
    copied = _copied(HOME, importer.CODEX_ROOT)
    for kind, path, f in read:
        copy = kind == "codex" and _is_copied(path, copied)
        plan = f.plan
        if plan is not None:
            if kind == "codex":
                if codex_plan is None or plan[0] > codex_plan[0]:
                    codex_plan = plan
            elif claude_plan is None or plan[0] > claude_plan[0]:
                claude_plan = plan
        if f.cwd not in homes:
            ticket = next((t for t in every if t.get("copy", "") == f.cwd), None)
            homes[f.cwd] = ticket.get("project", "") if ticket is not None else _home_of(f.cwd, HOME)
        home = homes[f.cwd]
        if _project(home, HOME):
            projects.add(home)
        if not (not project or home == project) or not (not tool or kind == tool):
            continue
        s = f.start
        if s is not None and kind != "grok" and not copy and since <= s.at < until:
            all_ = starts.setdefault(kind, [0, 0, {}])
            all_[0] += 1
            all_[1] += s.tokens
            for k, n in s.parts.items():
                all_[2][k] = all_[2].get(k, 0) + n
        chat = f"{kind}:{_chat_of(path)[0]}"
        for c in f.calls:
            if not (since <= c.at < until and not (copy and not c.model)):
                continue
            if c.key in seen:
                i = seen[c.key]
                if c.t.output > calls[i][3].t.output:
                    calls[i][3].t = c.t
                continue
            seen[c.key] = len(calls)
            calls.append((kind, chat, f.cwd, c))

    for name, home, kind, c in recorded:
        if _project(home, HOME):
            projects.add(home)
        if (not project or home == project) and (not tool or kind == tool) and since <= c.at < until:
            calls.append((kind, "", name, c))

    all_sum, limit, clash = Sum(), Sum(), Sum()
    by_agent: dict[str, Sum] = {}
    agents: dict[str, Sum] = {}
    hours: dict[tuple[int, str], list] = {}
    chats: dict[str, tuple[str, Sum]] = {}
    folders: dict[str, Sum] = {}
    unpriced: set[str] = set()
    for kind, chat, cwd, c in calls:
        all_sum.add(c)
        agents.setdefault(kind, Sum()).add(c)
        hour = hours.setdefault((int(c.at / 3600.0) * 3600, kind), [0, 0.0])
        price = c.price()
        hour[0] += c.t.prompt() + c.t.output
        hour[1] += price[0] if price else 0.0
        if not chat:
            by_agent.setdefault(cwd, Sum()).add(c)
        else:
            chats.setdefault(chat, (kind, Sum()))[1].add(c)
            folders.setdefault(cwd, Sum()).add(c)
        if c.limit:
            limit.add(c)
        if c.clash:
            clash.add(c)
        if price is None:
            unpriced.add(c.model)

    agent_rows = [{"tool": name, "sessions": sum(1 for k, _ in chats.values() if k == name), "sum": s.json()}
                  for name, s in sorted(agents.items())]
    by_ticket = {}
    for t in every:
        s = folders.get(t.get("copy", ""))
        if s is not None:
            by_ticket[t.get("id", "")] = s.json()
    by_ticket = dict(sorted(by_ticket.items()))
    top = sorted(((cid, s) for cid, (_, s) in chats.items()), key=lambda x: -x[1].total)[:10]
    top_rows = []
    for cid, s in top:
        kind, _, path = cid.partition(":")
        from . import local

        head = local._head(Path(path), "codex" if kind == "codex" else "claude") if path else None
        top_rows.append({"id": cid, "title": head["title"] if head else "(no message)", "sum": s.json()})
    start_rows = []
    for kind, (n, tokens, parts) in sorted(starts.items()):
        rows = [(k, chars * 2 // 5 // n) for k, chars in sorted(parts.items())]
        rows = [p for p in rows if p[1] > 0]
        rows.sort(key=lambda p: -p[1])
        rest = tokens // n - sum(p[1] for p in rows)
        rows.append(("System prompt, built-in tools and the request", max(rest, 0)))
        start_rows.append({"tool": kind, "sessions": n, "tokens": tokens // n, "parts": [[k, v] for k, v in rows]})
    return {
        "all": all_sum.json(),
        "sessions": len(chats),
        "agents": agent_rows,
        "hours": [[t, kind, n, cost] for (t, kind), (n, cost) in sorted(hours.items())],
        "projects": sorted(projects),
        "byAgent": {name: s.json() for name, s in sorted(by_agent.items())},
        "tickets": by_ticket,
        "chats": {cid: s.json() for cid, (_, s) in chats.items()},
        "top": top_rows,
        "runs": _runs(every, since, until, tool),
        "waste": {"limit": limit.json(), "clash": clash.json()},
        "starts": start_rows,
        "limits": _limits(codex_plan, claude_plan),
        "unpriced": sorted(unpriced),
    }
