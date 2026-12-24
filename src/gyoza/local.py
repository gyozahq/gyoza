"""The person's own chats, read from where Claude Code and Codex keep them on this machine,
grouped by the project folder they ran in. Nothing leaves the machine.
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime
from pathlib import Path

from knowledge_factory import importer
from knowledge_factory.sync import START

from . import images, tickets

ADDED = Path.home() / ".gyoza" / "projects.jsonl"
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


def chats(days: int | None = 60, since: float = 0) -> list[dict]:
    """Every Claude Code and Codex chat from the last `days` (None for all history), newest first.
    With `since`, only files changed after that time are opened."""
    if days is None:
        found = ([(p, "claude") for p in importer.ROOT.glob("*/*.jsonl")]
                 + [(p, "codex") for p in importer.CODEX_ROOT.glob("*/*/*/*.jsonl")])
    else:
        found = [(p, "claude") for p in importer.sessions(days)] + [(p, "codex") for p in importer.sessions(days, agent="codex")]
    out = [h for p, tool in found if p.stat().st_mtime > since and (h := _head(p, tool)) and _project(h["cwd"])]
    return sorted(out, key=lambda c: -c["time"])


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
    for c in chats(days):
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
    tool, _, path = chat_id.partition(":")
    p = Path(path)
    if not p.exists() or not any(root in p.parents for root in (importer.ROOT, importer.CODEX_ROOT)):
        return {"id": chat_id, "turns": []}
    changed = p.stat().st_mtime  # taken before reading, so a write during the read is seen next time
    if changed <= since:
        return {"id": chat_id, "time": changed, "same": True}
    turns = _codex_turns(p) if tool == "codex" else _claude_turns(p)
    return {"id": chat_id, "tool": tool, "time": changed, "turns": turns, **noticed(p.stem[-36:] if tool == "codex" else p.stem)}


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


def _claude_turns(path: Path) -> list[dict]:
    """Each person message with what the agent did after it, in order: its text, thinking and tool calls
    (input, output, and for edits the changed lines)."""
    out: list[dict] = []
    calls: dict[str, dict] = {}
    hooked: set[str] = set()  # lines from session-start hooks not yet checked against a reply
    shown: set = set()
    seen: dict[str, tuple[dict, str]] = {}  # last usage of each assistant message id, so streaming chunks count once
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
                shown, seen = images.known(out[-1]["images"]), {}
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
            u = msg.get("usage") or {}
            call = claude_call(u)
            if any(call.values()):
                model, mid = str(msg.get("model") or ""), str(msg.get("id") or "")
                if mid and mid in seen:
                    drop_call(t["tokens"], *seen[mid])
                apply_call(t["tokens"], call, model, call["input"] + call["cache_write"] + call["cache_read"])
                if mid:
                    seen[mid] = (call, model)
    return _finish(out)


CMD = re.compile(r'tools\.(exec_command|apply_patch|view_image)\(\{?\s*(?:cmd|input|path)?\s*:?\s*("(?:[^"\\]|\\.)*"|`[^`]*`)')


def _codex_turns(path: Path) -> list[dict]:
    """_claude_turns() for a Codex session file. Newer files record each finished step on its own;
    older ones only hold the scripts the agent ran, so commands are read out of those."""
    out: list[dict] = []
    calls: dict[str, list] = {}
    shown: set = set()
    cwd, model, window, prev = "", "", 0, None  # prev: last total_token_usage, to skip a repeated token_count
    items = '"item_completed"' in path.read_text(errors="replace")
    for line in path.open(errors="replace"):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        p, stamp = d.get("payload") or {}, d.get("timestamp")
        kind = p.get("type")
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
            u, totals = info.get("last_token_usage") or {}, info.get("total_token_usage") or {}
            key = tuple(_n(totals, k) for k in ("input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens")) if totals else None
            call = codex_call(u)
            window = int(info.get("model_context_window") or 0) or window
            if any(call.values()) and (key is None or key != prev):
                apply_call(t["tokens"], call, model, _n(u, "input_tokens"), window)
                if key is not None:
                    prev = key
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
