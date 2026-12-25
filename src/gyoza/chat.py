"""Chat with Claude Code or Codex in a project folder, on the person's own plan.

Each message runs the real CLI, so the chat is saved where that tool always saves it, the knowledge
factory reads it like any other chat, and the folder's instruction files give the agent what Gyoza knows.
Prints one JSON event per line while the agent works:
  {"t": "session", "id"}  {"t": "setup", "text"}  {"t": "text", "text"}  {"t": "tool", "name", "input"}  {"t": "output", "text"}
  (text, tool and output also carry "images": paths of the pictures to show with them)
  {"t": "done", "ok", "ms", "tokens": {...}, "value_usd", "model", "chat"}  {"t": "error", "text"}
  {"t": "limit", "tool", "resets", "text"} when the plan's usage limit stopped the run; "done" repeats its text
  {"t": "account", "name", "text"} the account in use, when the agent has more than one; "text" says why it changed
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from knowledge_factory import importer

from . import accounts, images
from .local import hook_lines, split_setup, trim

SHORT = 600  # characters of an error message shown live


def _own(name: str) -> bool:
    """Whether a variable is for Gyoza's own process. An agent that got it would import Gyoza's code."""
    return name in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV") or name.startswith("GYOZA_")


@contextmanager
def without_own_env():
    """Takes Gyoza's own variables out of this process while an agent runs, then puts them back."""
    kept = {k: os.environ.pop(k) for k in list(os.environ) if _own(k)}
    try:
        yield
    finally:
        os.environ.update(kept)


def _env() -> dict:
    """The person's environment without Gyoza's own variables, and with their login-shell PATH, since an app
    opened from the Dock starts with a bare PATH that does not find claude or codex."""
    env = {k: v for k, v in os.environ.items() if not _own(k)}
    try:
        path = subprocess.run([os.environ.get("SHELL", "/bin/zsh"), "-lc", "printf %s \"$PATH\""], capture_output=True,
                              text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        path = ""
    home = Path.home()
    usual = [home / ".local/bin", Path("/opt/homebrew/bin"), Path("/usr/local/bin"), home / ".npm-global/bin", home / ".bun/bin"]
    env["PATH"] = os.pathsep.join([path, *map(str, usual), env.get("PATH", "")])
    return env


def _project_env(folder: str) -> dict:
    """Lets `uv run` work inside an agent's sandbox: it uses the folder's .venv as it is, with a cache
    inside it, because the shared cache is closed to agents."""
    venv = Path(folder) / ".venv"
    return {"UV_NO_SYNC": "1", "UV_CACHE_DIR": str(venv / ".uv-cache")} if venv.is_dir() else {}


def _short(v) -> str:
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= SHORT else s[:SHORT] + " …"


# How much a thread may do: plan (read and propose only), edit (change files in the folder), full (anything).
ACCESS = {"plan": ("plan", "read-only"), "edit": ("acceptEdits", "workspace-write"),
          "full": ("bypassPermissions", "danger-full-access")}

CLAUDE_EDIT_SETTINGS = {
    "sandbox": {"enabled": True, "autoAllowBashIfSandboxed": True,
                "allowUnsandboxedCommands": False, "failIfUnavailable": True,
                # uv itself and the Pythons it installs, which a project's .venv points to.
                "filesystem": {"allowRead": ["~/.local/bin/uv", "~/.local/share/uv/python"]}},
    "permissions": {"blockReadsOutsideWorkingDirectories": True},
}

# What a new Claude thread can start without: the person's own rule files (~/.claude/rules), and every
# connector but Gyoza's two. Project files, hooks and skills always load.
SKIPS = ("rules", "connectors")
OWN_SERVERS = ("knowledge-factory", "gyoza-team")
OWN_MCP = Path.home() / ".gyoza" / "own-mcp.json"
SKIPPED = Path.home() / ".gyoza" / "skipped.json"  # by session, so a resume starts the same way

IMAGES = (".png", ".jpg", ".jpeg", ".gif", ".webp")
PASTED = Path.home() / ".gyoza" / "attachments"


def save_image(data: str) -> Path:
    """Saves a pasted PNG (base64) in a folder of its own, so an agent can be given that image and no other."""
    png = base64.b64decode(data, validate=True)
    if not png.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("not a PNG image")
    PASTED.mkdir(parents=True, exist_ok=True)
    path = Path(tempfile.mkdtemp(dir=PASTED)) / time.strftime("screenshot-%H%M%S.png")
    path.write_bytes(png)
    return path


def _own_servers() -> str:
    """A connector file with only Gyoza's own two, copied from the person's Claude setup. It can hold keys,
    so only they can read it."""
    try:
        servers = json.loads((Path.home() / ".claude.json").read_text()).get("mcpServers", {})
    except (OSError, ValueError):
        servers = {}
    OWN_MCP.parent.mkdir(parents=True, exist_ok=True)
    OWN_MCP.touch(mode=0o600)
    OWN_MCP.write_text(json.dumps({"mcpServers": {k: v for k, v in servers.items() if k in OWN_SERVERS}}))
    return str(OWN_MCP)


def _skipped() -> dict:
    try:
        return json.loads(SKIPPED.read_text())
    except (OSError, ValueError):
        return {}


def loads() -> dict:
    """What a new Claude thread loads that it can start without: the size of the person's rule files."""
    files = list((Path.home() / ".claude" / "rules").rglob("*.md"))
    return {"rules": {"files": len(files), "kb": round(sum(f.stat().st_size for f in files) / 1000)}}


def command(tool: str, folder: str, text: str, resume: str = "", model: str = "", effort: str = "",
            access: str = "edit", attach: list[str] | None = None, without: list[str] | None = None,
            browser: bool = False) -> list[str]:
    """The CLI call for one message, at the thread's access level; nothing asks for approval mid-run.
    Attached files are named in the message so the agent reads them; Codex also gets images directly.
    `browser` lets Claude use Chrome, in its auto mode so risky actions are still checked."""
    claude_mode, codex_box = ACCESS.get(access, ACCESS["edit"])
    attach = [str(Path(a).expanduser()) for a in attach or []]
    if attach:
        text += images.ATTACHED + "\n".join(f"- {a}" for a in attach)
    if tool == "codex":
        head = ["codex", "exec", "--json", "--skip-git-repo-check", "-s", codex_box, "-C", folder]
        head += [f"--image={a}" for a in attach if a.lower().endswith(IMAGES)]
        head += (["-m", model] if model else []) + (["-c", f"model_reasoning_effort={effort}"] if effort else [])
        return head + (["resume", resume, text] if resume else [text])
    settings = dict(CLAUDE_EDIT_SETTINGS) if claude_mode == "acceptEdits" else {}
    if browser and claude_mode != "plan":
        claude_mode = "auto"  # also in place of full access, which would skip every check
    head = ["claude", "-p", text, "--output-format", "stream-json", "--verbose", "--permission-mode", claude_mode,
            "--chrome" if browser else "--no-chrome"]
    if "rules" in (without or []):
        settings["claudeMdExcludes"] = [str(Path.home() / ".claude" / "rules" / "**")]
    if settings:
        head += ["--settings", json.dumps(settings)]
    if "connectors" in (without or []):
        head += ["--strict-mcp-config", "--mcp-config", _own_servers()]
    # Claude only reads inside its working folders, so the folder of each pasted image is added.
    for a in attach:
        if Path(a).parent.parent == PASTED:
            head += ["--add-dir", str(Path(a).parent)]
    return head + (
        ["--resume", resume] if resume else []) + (["--model", model] if model else []) + (["--effort", effort] if effort else [])


def models() -> list[dict]:
    """Each plan this Mac is signed in to, read from the tools' own status commands, with the models it can pick."""
    import subprocess

    def run(*a: str) -> str:
        try:
            r = subprocess.run(a, capture_output=True, text=True, timeout=30)
            return r.stdout + r.stderr if a[1] == "login" else r.stdout
        except (OSError, subprocess.TimeoutExpired):
            return ""

    out = []
    try:
        st = json.loads(run("claude", "auth", "status") or "{}")
    except json.JSONDecodeError:
        st = {}
    out.append({"tool": "claude", "name": "Claude", "signed_in": bool(st.get("loggedIn")),
                "plan": st.get("subscriptionType") or ("API key" if st.get("loggedIn") else ""),
                "models": [{"id": m, "name": m.title()} for m in ("opus", "sonnet", "haiku", "fable")],
                "efforts": ["low", "medium", "high", "xhigh", "max"]})
    status = run("codex", "login", "status")
    try:
        ms = [m for m in json.loads(run("codex", "debug", "models") or "{}").get("models", []) if m.get("visibility") == "list"]
    except json.JSONDecodeError:
        ms = []
    out.append({"tool": "codex", "name": "Codex", "signed_in": "Logged in" in status,
                "plan": "ChatGPT plan" if "ChatGPT" in status else ("API key" if "Logged in" in status else ""),
                "models": [{"id": m["slug"], "name": m.get("display_name", m["slug"]),
                            "efforts": [r.get("effort") if isinstance(r, dict) else r for r in m.get("supported_reasoning_levels", [])]} for m in ms],
                "efforts": []})
    return out


LIMITS = Path.home() / ".gyoza" / "limits.json"
LIMIT = re.compile(r"hit your [^.]*\blimit|usage limit reached|out of (usage )?credits", re.I)
AGAIN = re.compile(r"try again at (?:(\w{3} \d+)\w\w, (\d{4}) )?(\d+:\d\d [AP]M)", re.I)

RESETS = re.compile(r"resets (?:(\w{3}) (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d\d))? ?([ap]m)(?: \(([\w/+-]+)\))?", re.I)


def _claude_resets(m: re.Match) -> float:
    """Claude's "resets 5:30am (Asia/Calcutta)", with a date such as "Oct 9, 10am" if not today."""
    month, day, hour, minute, half, zone = m.groups()
    try:
        tz = ZoneInfo(zone) if zone else None
    except (KeyError, ValueError):
        tz = None
    now = datetime.now(tz)
    at = now.replace(hour=int(hour) % 12 + (12 if half.lower() == "pm" else 0), minute=int(minute or 0),
                     second=0, microsecond=0)
    if month:
        at = at.replace(month=datetime.strptime(month, "%b").month, day=int(day))
        if at < now - timedelta(days=1):
            at = at.replace(year=at.year + 1)
    elif at <= now - timedelta(minutes=1):
        at += timedelta(days=1)
    return at.timestamp()


def _resets(text: str) -> float:
    """The reset time in a limit message as a timestamp. It is a clock time, with a date if not today."""
    m = AGAIN.search(text)
    if not m:
        claude = RESETS.search(text)
        return _claude_resets(claude) if claude else 0
    if m[1]:
        return datetime.strptime(f"{m[1]} {m[2]} {m[3]}", "%b %d %Y %I:%M %p").timestamp()
    now = datetime.now()
    at = datetime.combine(now, datetime.strptime(m[3], "%I:%M %p").time())
    return (at if at > now - timedelta(minutes=1) else at + timedelta(days=1)).timestamp()


def clock(at: float) -> str:
    """A time as "2:30 AM", with the date if it is not today."""
    t = datetime.fromtimestamp(at)
    day = "" if t.date() == datetime.now().date() else f"{t:%b} {t.day}, "
    return f"{day}{t.hour % 12 or 12}:{t:%M %p}"


def limit_event(tool: str, error: str, resets: float = 0) -> dict | None:
    """The event for an error that says the plan's usage limit is reached, or None for any other error."""
    if not LIMIT.search(error):
        return None
    resets = resets or _resets(error)
    when = f", resets {clock(resets)}" if resets else ""
    return {"t": "limit", "tool": tool, "resets": resets, "text": f"{tool.title()}: limit reached{when}"}


RETRY = 3600  # seconds before an account with an unknown reset time is tried again


def _saved_limits() -> dict:
    try:
        return json.loads(LIMITS.read_text())
    except (OSError, ValueError):
        return {}


def _key(tool: str, name: str) -> str:
    return tool if name == accounts.MAIN else f"{tool}/{name}"


def limit_of(tool: str, name: str) -> dict | None:
    """The account's limit if it is still at it."""
    v = _saved_limits().get(_key(tool, name))
    if not v:
        return None
    until = v["resets"] or v.get("at", 0) + RETRY
    return v if until > time.time() else None


def limits() -> dict:
    """The agents with every account at its limit now, by tool, with the limit that ends first."""
    out = {}
    for tool in accounts.TOOLS:
        found = [limit_of(tool, n) for n in accounts.names(tool)]
        if all(found):
            out[tool] = min(found, key=lambda v: v["resets"] or float("inf"))
    return out


def _keep_limit(tool: str, name: str, ev: dict | None) -> None:
    """Remembers an account's limit, or forgets it after a run that worked."""
    d, key = _saved_limits(), _key(tool, name)
    if ev or key in d:
        d.pop(key, None)
        if ev:
            d[key] = {"resets": ev["resets"], "text": ev["text"], "at": time.time()}
        LIMITS.parent.mkdir(parents=True, exist_ok=True)
        LIMITS.write_text(json.dumps(d))


def set_limit(tool: str, name: str, minutes: float) -> str:
    """Marks an account limited without using it up, to try out the switch. 0 minutes clears it."""
    if name not in accounts.names(tool):
        raise SystemExit(f"No {tool} account {name}.")
    at = time.time() + minutes * 60
    ev = {"resets": at, "text": f"{tool.title()}: limit reached, resets {clock(at)}"} if minutes > 0 else None
    _keep_limit(tool, name, ev)
    return ev["text"] if ev else f"{tool.title()} {name}: ready"


def _free(tool: str, tried: set[str]) -> str:
    """The next account that is not at its limit and has not been tried for this message."""
    return next((n for n in accounts.names(tool) if n not in tried and not limit_of(tool, n)), "")


def _summary(tool: str, session: str, text: str) -> str:
    """The message for a new thread that takes over from one that could not be continued."""
    path = saved(tool, session).partition(":")[2]
    try:
        turns = (importer.codex_turns if tool == "codex" else importer.turns)(Path(path)) if path else []
    except OSError:
        turns = []
    said = [r for t in turns for r in t["replies"] if not LIMIT.search(r)]
    last = f"\n\nThe last reply there was:\n{said[-1][-2000:]}" if said else ""
    return f"This carries on an earlier thread that could not be continued here.{last}\n\nThe message now:\n{text}"


def _claude(d: dict, hooked: set[str]):
    """Events for one line of Claude's output. `hooked` holds session-start hook lines until the first reply."""
    t = d.get("type")
    if t == "assistant" and d.get("error"):  # the CLI's own message about a failed request
        yield {"t": "error", "text": _short(importer._text((d.get("message") or {}).get("content")) or d["error"])}
        return
    if t == "system" and d.get("subtype") == "init":
        yield {"t": "session", "id": d.get("session_id", "")}
    elif t == "system" and d.get("subtype") == "hook_response" and d.get("hook_event") == "SessionStart":
        hooked |= hook_lines(d.get("output") or "")
    elif t in ("assistant", "user"):
        for b in (d.get("message") or {}).get("content") or []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and t == "assistant" and b.get("text", "").strip():
                setup, text = split_setup(b["text"], hooked)
                hooked.clear()
                if setup:
                    yield {"t": "setup", "text": setup}
                if text:
                    yield {"t": "text", "text": text}
            elif b.get("type") == "tool_use":
                yield {"t": "tool", "id": b.get("id"), "name": b.get("name", ""), "input": trim(b.get("input") or {})}
            elif b.get("type") == "tool_result":
                c = b.get("content")
                yield {"t": "output", "id": b.get("tool_use_id"), "text": trim(importer._text(c) if not isinstance(c, str) else c),
                       "error": bool(b.get("is_error")), "result": c}
    elif t == "result":
        u = d.get("usage") or {}
        if d.get("is_error") and d.get("result"):
            yield {"t": "error", "text": _short(d["result"])}
        yield {"t": "done", "ok": d.get("subtype") == "success" and not d.get("is_error"), "ms": d.get("duration_ms", 0),
               "tokens": {"in": u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0),
                          "out": u.get("output_tokens", 0), "cached": u.get("cache_read_input_tokens", 0),
                          "cache_write": u.get("cache_creation_input_tokens", 0)},
               "value_usd": round(d.get("total_cost_usd") or 0, 4), "model": next(iter(d.get("modelUsage") or {}), "")}


def _codex(d: dict):
    t, it = d.get("type"), d.get("item") or {}
    kind = it.get("type")
    if t == "thread.started":
        yield {"t": "session", "id": d.get("thread_id", "")}
    elif t == "item.started" and kind == "command_execution":
        yield {"t": "tool", "id": it.get("id"), "name": "shell", "input": {"command": trim(it.get("command", ""))}}
    elif t == "item.completed" and kind == "command_execution":
        yield {"t": "output", "id": it.get("id"), "text": trim(it.get("aggregated_output", "") or f"exit {it.get('exit_code', '')}"),
               "error": it.get("exit_code") not in (0, None)}
    elif t == "item.completed" and kind == "agent_message" and it.get("text", "").strip():
        yield {"t": "text", "text": it["text"]}
    elif t == "item.completed" and kind in ("file_change", "mcp_tool_call", "web_search"):
        yield {"t": "tool", "name": kind.replace("_", " "), "input": trim({k: v for k, v in it.items() if k not in ("id", "type")}),
               "result": it.get("result")}
    elif t == "turn.completed":
        u = d.get("usage") or {}
        yield {"t": "done", "ok": True, "tokens": {"in": u.get("input_tokens", 0), "out": u.get("output_tokens", 0),
                                                   "cached": u.get("cached_input_tokens", 0)}, "value_usd": None}
    elif t in ("turn.failed", "error"):
        e = d.get("error") or d.get("message") or d
        yield {"t": "error", "text": _short(e.get("message") or e if isinstance(e, dict) else e)}


def saved(tool: str, session: str) -> str:
    """The chat id the app opens once the message is done: where the CLI saved this session."""
    if not session:
        return ""
    hits = (list(importer.CODEX_ROOT.glob(f"*/*/*/*{session}.jsonl")) if tool == "codex"
            else list(importer.ROOT.glob(f"*/{session}.jsonl")))
    return f"{tool}:{hits[0]}" if hits else ""


def add_images(ev: dict, calls: dict, shown: set, folder: str, start: float) -> None:
    """Puts the images to show on one live event. `calls` keeps each tool call's input until its output comes."""
    call, result = ev.pop("id", None), ev.pop("result", None)
    if ev["t"] == "text":
        ev["images"] = images.written(ev["text"], folder, start, time.time())
    elif ev["t"] == "tool" and call:
        calls[call] = ev["input"]
    elif ev["t"] in ("tool", "output"):
        said = [calls.pop(call, None), ev.get("input"), ev.get("text")]
        ev["images"] = images.of_step(said, result, folder, start, time.time(), shown)


def context(path: str) -> tuple[int, float]:
    """A Claude session's size in tokens and the time of its last reply, from its chat file."""
    size, at = 0, 0.0
    with Path(path).open(errors="replace") as lines:
        for line in lines:
            try:
                d = json.loads(line)
                u = d["message"]["usage"]
                n = sum(u.get(k, 0) for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
                if n and not d.get("isSidechain"):
                    size, at = n, datetime.fromisoformat(d["timestamp"].replace("Z", "+00:00")).timestamp()
            except (ValueError, KeyError, TypeError):
                continue
    return size, at


def _note(folder: str, tool: str, session: str, run: dict | None = None) -> None:
    """Keeps the run on its ticket, if the folder is a ticket's copy. A failed write never stops a run."""
    from . import tickets

    try:
        tickets.note(folder, tool, session, run)
    except OSError as e:
        print(f"The ticket was not updated: {e}", file=sys.stderr)


def _emit(out, ev: dict) -> None:
    print(json.dumps(ev, ensure_ascii=False), file=out, flush=True)


def _attempt(tool: str, cmd: list[str], folder: str, env: dict, out, session: str, *, spare: bool, retryable: bool,
             fresh: bool, ticket: bool, without: list[str], start: float, calls: dict, shown: set) -> dict:
    """One run of the CLI, printing its events. With another account to go to (`spare`), a limit is
    not printed. With `retryable`, errors are held back until the agent has answered something."""
    cmd[0] = shutil.which(cmd[0], path=env["PATH"]) or cmd[0]
    p = subprocess.Popen(cmd, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, text=True, bufsize=1)
    # Stop from the window ends this process; take the agent down with it.
    signal.signal(signal.SIGTERM, lambda *_: (p.terminate(), sys.exit(143)))
    hooked: set[str] = set()
    parse = _codex if tool == "codex" else lambda d: _claude(d, hooked)
    done, limit, resets, error, answered, held = None, None, 0, "", False, []
    started = 0  # tokens a new thread's first call read, before any work
    for line in p.stdout:
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        info = d.get("rate_limit_info") or {}  # Claude sends the reset time on its own, before the error
        if info.get("status") == "rejected":
            resets = info.get("resetsAt") or 0
        if tool == "claude" and fresh and not started and d.get("type") == "assistant" and not d.get("parent_tool_use_id"):
            u = (d.get("message") or {}).get("usage") or {}
            started = sum(u.get(k, 0) for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
        for ev in parse(d):
            if ev["t"] == "session":
                session = ev["id"] or session
                if ticket:
                    _note(folder, tool, session)
                if without and session:
                    SKIPPED.parent.mkdir(parents=True, exist_ok=True)
                    SKIPPED.write_text(json.dumps({**_skipped(), session: without}))
            if ev["t"] == "done":
                done = ev
                continue
            if ev["t"] == "error":
                if ev["text"] == error:
                    continue  # both tools report one failure twice
                error = ev["text"]
                if found := limit_event(tool, error, resets):
                    limit = found
                    if not spare:
                        _emit(out, found)
                    continue
                if retryable and not answered:
                    held.append(ev)
                    continue
            if ev["t"] in ("text", "tool", "output"):
                add_images(ev, calls, shown, folder, start)
            answered = answered or ev["t"] in ("text", "tool")
            _emit(out, ev)
    code = p.wait()
    if code and not done and not error:
        err = (p.stderr.read() or "").strip().splitlines()
        ev = {"t": "error", "text": err[-1] if err else f"{tool} stopped (exit {code})"}
        held.append(ev) if retryable and not answered else _emit(out, ev)
    done = done or {"t": "done", "ok": code == 0 and not limit, "tokens": {}, "value_usd": None}
    return {"done": done, "limit": limit, "code": code, "session": session, "answered": answered, "held": held,
            "started": started}


def send(tool: str, folder: str, text: str, resume: str = "", out=sys.stdout, model: str = "", effort: str = "",
         access: str = "edit", attach: list[str] | None = None, without: list[str] | None = None,
         browser: bool = False, ticket: bool = True) -> int:
    """Run one message and print its events as they happen. When an account is at its limit, the
    same message goes to the next free one. `ticket` keeps the run on the folder's ticket."""
    folder = str(Path(folder).expanduser())
    if not Path(folder).is_dir():
        _emit(out, {"t": "error", "text": f"no such folder: {folder}"})
        return 1
    start, session, fresh = time.time(), resume, not resume
    without = _skipped().get(resume, []) if resume else [x for x in SKIPS if x in (without or [])]
    without = without if tool == "claude" else []
    env = _env()
    if access == "edit":
        env |= _project_env(folder)
    # A thread stays on its account until that one is at its limit.
    before = accounts.of_thread(tool, resume) if resume else ""
    name = before if before and not limit_of(tool, before) else _free(tool, set()) or before or accounts.MAIN
    several, tried, switched = len(accounts.names(tool)) > 1, set(), False
    why = ""
    if before and name != before:
        why, switched = f"{before} is at its limit. This message uses {name}.", True
    message, started, calls, shown = text, 0, {}, images.known(attach or [])
    while True:
        tried.add(name)
        if several:
            _emit(out, {"t": "account", "name": name, "text": why})
        cmd = command(tool, folder, message, resume, model, effort, access, attach, without, browser)
        if "connectors" not in without:  # they would undo a thread started without connectors
            cmd += accounts.connector_args(tool, name)
        try:
            r = _attempt(tool, cmd, folder, accounts.use(env, tool, name), out, session,
                         spare=bool(_free(tool, tried)), retryable=switched and bool(resume), fresh=fresh,
                         ticket=ticket, without=without, start=start, calls=calls, shown=shown)
        except FileNotFoundError:
            _emit(out, {"t": "error", "text": f"{tool} is not installed on this Mac"})
            return 1
        session, started = r["session"], started or r["started"]
        accounts.keep_thread(tool, session, name)
        if r["limit"]:
            _keep_limit(tool, name, r["limit"])
            if nxt := _free(tool, tried):
                why = f"{name}: {r['limit']['text'].partition(': ')[2]}. Continuing on {nxt}."
                name, switched, resume = nxt, True, session
                continue
        elif switched and resume and r["code"] and not r["answered"]:
            why = f"{name} could not continue the thread, so it starts a new one with a summary."
            message, resume, session = _summary(tool, resume, text), "", ""
            continue
        break
    for ev in r["held"]:
        _emit(out, ev)
    done, limit, code = r["done"], r["limit"], r["code"]
    if done["ok"]:
        _keep_limit(tool, name, None)
    elif limit:
        done["limit"] = limit["text"]
    if several:
        done["account"] = name
    done.setdefault("ms", int((time.time() - start) * 1000))
    done["chat"] = saved(tool, session)
    done["start"], done["without"] = started, without
    used = done.get("tokens") or {}
    if ticket:
        _note(folder, tool, session, {"at": start, "agent": tool, "resumed": bool(resume), "ms": done["ms"],
                                      "failed": not done["ok"], "limit": bool(limit),
                                      **{k: used.get(k, 0) for k in ("in", "cache_write", "cached", "out")}})
    _emit(out, done)
    return 0 if code == 0 else 1


def changes(folder: str, limit: int = 400_000) -> dict:
    """What changed in a folder: the files and one diff, new files included. On a branch that is everything
    since it left its base, committed or not, with its commits; elsewhere only what is not committed."""
    from . import git as repo_git

    f =Path(folder).expanduser()
    git = lambda *a: subprocess.run(["git", "-C", str(f), "-c", "core.quotePath=false", *a], capture_output=True, text=True, timeout=20)  # noqa: E731
    if git("rev-parse", "--is-inside-work-tree").returncode:
        return {"git": False, "files": [], "diff": ""}
    files = []
    entries = iter(git("status", "--porcelain=v1", "-uall", "-z").stdout.split("\0"))
    for e in entries:
        if e:
            files.append({"status": e[:2].strip(), "path": e[3:], "committed": False})
            if e[0] in "RC":
                next(entries, None)  # the old name of a renamed file
    diff, branch = "", {}
    if git("rev-parse", "HEAD").returncode == 0:
        branch = repo_git.branch_start(f)
        since = branch.get("start") or "HEAD"
        diff = git("diff", since, "--no-color", "--no-ext-diff").stdout
        pending = {x["path"] for x in files}
        files += [{"status": "", "path": p, "committed": True} for p in
                  git("diff", since, "--name-only", "-z").stdout.split("\0") if p and p not in pending]
    for x in files:  # new files, shown without touching git's index
        if x["status"] == "??" and len(diff) < limit:
            diff += git("diff", "--no-index", "--no-color", "/dev/null", x["path"]).stdout
    copy = repo_git.is_copy(f)  # `base` is where the branch started, `into` is what a merge goes to
    return {"git": True, "branch": git("branch", "--show-current").stdout.strip(), "files": files,
            "base": branch.get("base", ""), "commits": branch.get("commits", []),
            "diff": diff[:limit], "cut": len(diff) > limit, "copy": copy,
            "conflicts": repo_git.conflicts(f), "into": repo_git.base(f) if copy else "",
            "repo": str(repo_git.main_repo(f) or f) if copy else str(f),
            "remote": bool(git("remote").stdout.strip())}


def connectors() -> list[dict]:
    """Every connector (MCP server) each agent on this Mac has, by name, with its state. Names and
    states only: commands, keys and headers are never read out."""
    import subprocess

    def run(*a: str) -> str:  # from home: Claude skips its check in folders it was not told to trust
        try:
            return subprocess.run(a, capture_output=True, text=True, timeout=90, cwd=Path.home()).stdout
        except (OSError, subprocess.TimeoutExpired):
            return ""

    plain = lambda n: re.sub(r"^(claude\.ai |plugin:[^:]+:)", "", n).strip().lower().replace(" ", "-")
    rows: dict[str, dict] = {}
    for ln in run("claude", "mcp", "list").splitlines():
        m = re.match(r"^(.+?): .* - (.)\s*(.+)$", ln)
        if m:
            st = "on" if "Connected" in m[3] else "sign-in" if "auth" in m[3].lower() else "off"
            rows.setdefault(plain(m[1]), {"name": plain(m[1])})["claude"] = st
    try:
        cx = json.loads(run("codex", "mcp", "list", "--json") or "[]")
    except json.JSONDecodeError:
        cx = []
    for s in cx:
        st = "off" if not s.get("enabled") else "sign-in" if s.get("auth_status") == "not_logged_in" else "on"
        rows.setdefault(plain(s["name"]), {"name": plain(s["name"])})["codex"] = st
    if "gyoza-team" in rows:
        rows["gyoza-team"]["cloud"] = "on"  # cloud agents reach the team through this one
    return sorted(rows.values(), key=lambda r: (-sum(v == "on" for k, v in r.items() if k != "name"), r["name"]))
