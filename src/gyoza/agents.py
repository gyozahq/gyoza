"""Persistent agents: a long-lived lead agent per goal that, each turn, picks a few tasks and runs
each as a small worker on the person's own plan, inside the agent's workspace.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import subprocess
import time
import tomllib
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

from knowledge_factory import subscription

from .chat import limit_event, without_own_env
from .tickets import model_for

LEAD_GOAL = "Keep this project's tickets moving: finish what is open, verify it, merge it, and file what is broken."
WORKERS = 3
RETRY = 300  # seconds before the one early retry of a failed turn
AFTER_RESET = 60  # seconds past a plan's reset before the next turn
WORKER_TOOLS = "Read,Write,Edit,Grep,Glob,WebSearch,WebFetch,Bash"
# Destructive or escaping commands a worker cannot run, even inside the sandbox.
WORKER_DENY = (
    "Bash(sudo *),Bash(su *),Bash(doas *),Bash(ssh *),Bash(scp *),Bash(sftp *),"
    "Bash(git push *),Bash(shutdown *),Bash(reboot *),Bash(halt *),"
    "Bash(mkfs *),Bash(dd *),Bash(kill *),Bash(killall *),Bash(pkill *),"
    "Bash(launchctl *),Bash(crontab *),Bash(rm -rf *),Bash(rm -fr *)"
)
# Commands write only inside the workspace and never fall back to running outside the sandbox.
WORKER_SETTINGS = {"sandbox": {"enabled": True, "autoAllowBashIfSandboxed": True,
                               "allowUnsandboxedCommands": False, "failIfUnavailable": True}}
LEAD = """You lead a long-running agent. Your goal and the work so far are below.
Pick the next tasks that move the goal forward, at most {n}. Each task is done by a fresh worker
agent that can read and write files in the workspace, run sandboxed commands there and search the
web, and sees only your prompt, so write each prompt complete. When the goal is met or nothing is useful now, give no tasks.
To ask one of the other agents listed below for something instead, add a task with "agent": its name
and the message as "prompt"; it reads the message on its next turn and you see its answer in its notes.
A task marked failed or blocked did not get done: read why, and do not treat it as finished.
Reply with JSON only: {{"note": "one line on where things stand", "tasks": [{{"title": "...", "prompt": "...", "agent": ""}}]}}"""
# The worker says itself how it went; nothing here guesses from its words.
WORKER_END = """

Commands run in a sandbox: they cannot write outside this folder, and destructive ones are refused.
When you finish, end with JSON only:
{"ok": true or false, "blocked": true or false, "result": "what you did, or why you could not"}
Set ok to false if you could not do the task. Set blocked to true if something stopped you, such as a refused command."""


def root() -> Path:
    return Path.home() / ".gyoza" / "agents"


def new(name: str, goal: str, every: int = 60, plan: str = "claude-code", template: str = "",
        model: str = "", project: str = "") -> Path:
    """Makes an agent. One with a `project` is that project's lead, and a project has one."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", name):
        raise ValueError("name: lowercase letters, digits and dashes")
    project = os.path.abspath(Path(project).expanduser()) if project else ""  # as tickets name it
    if project and (other := next((c["name"] for c in _all() if c.get("project") == project and c["name"] != name), "")):
        raise ValueError(f"{other} already leads this project")
    d = root() / name
    (d / "workspace").mkdir(parents=True, exist_ok=True)
    (d / "agent.json").write_text(json.dumps({"name": name, "goal": goal, "every": every, "plan": plan, "model": model,
                                              "template": str(Path(template).expanduser()) if template else "",
                                              "project": project, "created": time.time()}, indent=2))
    return d


@contextmanager
def _one_turn(name: str):
    """Holds the agent's turn lock. Gives False when a turn is already running."""
    with (root() / name / "turn.lock").open("w") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        yield True


def load(name: str) -> dict:
    return json.loads((root() / name / "agent.json").read_text())


def update(name: str, **fields) -> dict:
    """Changes only these fields, so an edit made while a turn runs is kept."""
    path = root() / name / "agent.json"
    cfg = {**load(name), **fields}
    path.with_suffix(".tmp").write_text(json.dumps(cfg, indent=2))
    path.with_suffix(".tmp").replace(path)
    return cfg


def _tool(cfg: dict) -> str:
    return "codex" if cfg["plan"] == "codex" else "claude"


def model(cfg: dict) -> str:
    """The model the lead and workers use: the agent's own, else the same default as tickets."""
    return model_for(cfg, _tool(cfg))


def set_model(name: str, value: str) -> None:
    update(name, model=value)


def _finish(name: str, error: str = "") -> None:
    """Records how a turn ended and when the next one is: after the reset for a plan limit, soon for
    a first other failure, else after the usual interval."""
    cfg, now = load(name), time.time()
    every = cfg["every"] * 60
    if not error:
        update(name, good=now, next=now + every, error="", limit=0, fails=0)
        return
    found = limit_event(_tool(cfg), error)
    resets = found["resets"] if found else 0
    fails = 0 if resets else cfg.get("fails", 0) + 1
    wait = max(resets - now, 0) + AFTER_RESET if resets else min(RETRY, every) if fails == 1 else every
    update(name, next=now + wait, error=error, limit=resets, fails=fails)


def _why(e: Exception) -> str:
    return "took too long and was stopped" if isinstance(e, subprocess.TimeoutExpired) else str(e)[:300]


@contextmanager
def _log_lock(name: str):
    """One writer at a time for this agent's log, so a settle and an append do not clash."""
    path = root() / name / "log.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def _rows(name: str) -> list[dict]:
    p = root() / name / "log.jsonl"
    return [json.loads(ln) for ln in p.read_text().splitlines() if ln.strip()] if p.exists() else []


def _rewrite(name: str, rows: list[dict]) -> None:
    path = root() / name / "log.jsonl"
    tmp = path.with_suffix(".tmp")
    tmp.write_text("".join(json.dumps(r) + "\n" for r in rows))
    tmp.replace(path)


def _settle(name: str, rows: list[dict]) -> list[dict]:
    """A lead's Started line stays running until that ticket's run ends, then takes the real outcome."""
    try:
        cfg = load(name)
    except (OSError, ValueError):
        return rows
    if not cfg.get("project") or not any(r.get("status") == "running" for r in rows):
        return rows
    from . import lead, tickets

    by_id = {t["id"]: t for t in tickets.all_tickets(cfg["project"])}
    changed = False
    for r in rows:
        if r.get("kind") != "worker" or r.get("status") != "running":
            continue
        t = by_id.get(r.get("ticket", ""))
        if not t or (t["status"] == "doing" and lead.alive(t)):
            continue
        if t["status"] in ("review", "done"):
            r["status"] = "done"
            if not (r.get("result") or "").strip():
                r["result"] = "The run finished."
        else:
            r["status"] = "failed"
            r["result"] = t.get("note") or r.get("result") or "The run did not finish."
        changed = True
    if changed:
        _rewrite(name, rows)
    return rows


def log(name: str, limit: int | None = None) -> list[dict]:
    with _log_lock(name):
        rows = _settle(name, _rows(name))
    return rows[-limit:] if limit else rows


def _write(name: str, row: dict) -> None:
    with _log_lock(name):
        with (root() / name / "log.jsonl").open("a") as f:
            f.write(json.dumps({"at": time.time(), **row}) + "\n")


def seen(row: dict) -> str:
    """One log line for the next lead turn: kind, title, status, and a worker's result."""
    title = row.get("title") or row.get("note", "")
    line = f"- {row['kind']}: {title} [{row.get('status', '')}]"
    if row["kind"] == "worker" and (result := (row.get("result") or "").strip()):
        line += f" {result[:240]}"
    return line


def outcome(text: str) -> tuple[str, str]:
    """How a worker says it went (done, failed or blocked) and the text to keep.
    A reply without that verdict counts as done; the lead reads the reply on its next turn."""
    raw = (text or "").strip()
    if not raw:
        return "failed", "The worker said nothing."
    for m in reversed(list(re.finditer(r"\{", raw))):
        try:
            got = json.JSONDecoder().raw_decode(raw[m.start():])[0]
        except ValueError:
            continue
        if "ok" in got:
            status = "blocked" if got.get("blocked") is True else "done" if got["ok"] is True else "failed"
            return status, str(got.get("result") or raw)
    return "done", raw


def _instructions(cfg: dict) -> str:
    t = Path(cfg["template"]) if cfg.get("template") else None
    if not t or not t.exists():
        return ""
    parts = [(t / "instructions.md").read_text()] if (t / "instructions.md").exists() else []
    parts += [f"Skill {p.parent.name}:\n{p.read_text()}" for p in sorted(t.glob("skills/*/SKILL.md"))]
    return "\n\n".join(parts)


def _used(plan: str, output: str, model: str) -> dict | None:
    """The model and token counts in what one headless CLI call printed. None if it reported none."""
    events = []
    for line in output.splitlines():
        try:
            events.append(json.loads(line))
        except ValueError:
            continue
    events = [e for e in events if isinstance(e, dict)]
    if plan == "codex":
        turns = [e.get("usage") or {} for e in events if e.get("type") == "turn.completed"]
        if not turns:
            return None
        if not model:  # Codex does not print the model, so take the person's configured one
            config = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "config.toml"
            model = tomllib.loads(config.read_text()).get("model", "") if config.exists() else ""
        return {"tool": "codex", "model": model or "Codex default model",
                "usage": {k: sum(u.get(k, 0) for u in turns) for k in turns[0] if isinstance(turns[0][k], int)}}
    out = next((e for e in reversed(events) if e.get("usage")), None)
    if not out:
        return None
    models = out.get("modelUsage") or {}  # small side calls are listed too; the one that wrote most did the work
    model = max(models, key=lambda m: models[m].get("outputTokens", 0), default=model)
    return {"tool": "claude", "model": model, "usage": out["usage"]}


@contextmanager
def _counted(plan: str, cwd: Path, model: str, step: str):
    """Saves the tokens of the CLI calls made inside, also failed ones, next to the agent whose
    workspace is `cwd`. These calls keep no chat file, so the Usage page reads this instead."""
    real, printed = subscription.subprocess, []

    def run(*args, **kw):
        done = real.run(*args, **kw)
        printed.append(done.stdout)
        return done

    subscription.subprocess = SimpleNamespace(run=run, DEVNULL=real.DEVNULL)
    try:
        yield
    finally:
        subscription.subprocess = real
        for output in printed:
            if used := _used(plan, output, model):
                with (cwd.parent / "usage.jsonl").open("a") as f:
                    f.write(json.dumps({"at": time.time(), "step": step, **used}) + "\n")


@without_own_env()
def _lead(plan: str, system: str, prompt: str, cwd: Path, model: str = "") -> str:
    with _counted(plan, cwd, model, "lead"):
        return subscription.ask(plan, prompt, system=system, model=model, cwd=str(cwd))["result"]


@without_own_env()
def _worker(plan: str, prompt: str, cwd: Path, model: str = "") -> str:
    """One worker on the person's plan, able to change files and run commands only inside the workspace."""
    with _counted(plan, cwd, model, "worker"):
        if plan == "codex":
            return subscription.codex(prompt, model=model, cwd=str(cwd), sandbox="workspace-write", timeout=1200)["result"][-4000:]
        out = subscription.claude(prompt, model=model, cwd=str(cwd), timeout=1200,
                                  extra=["--tools", WORKER_TOOLS, "--allowedTools", WORKER_TOOLS,
                                         "--disallowedTools", WORKER_DENY, "--permission-mode", "acceptEdits",
                                         "--settings", json.dumps(WORKER_SETTINGS)])
    return str(out.get("result", ""))[-4000:]


def _plan_json(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.DOTALL)
    try:
        return json.loads(m.group(0)) if m else {}
    except json.JSONDecodeError:
        return {}


def turn(name: str, lead=_lead, worker=_worker, refresh=None) -> dict:
    """One turn, unless one is already running. A project's lead works its tickets."""
    load(name)
    with _one_turn(name) as free:
        if not free:
            return {"note": "A turn is already running; it reads new messages next time.", "tasks": []}
        if not load(name).get("project"):
            return _turn(name, lead, worker, refresh)
        from . import lead as project_lead

        cfg = load(name)
        update(name, last=time.time(), next=time.time() + cfg["every"] * 60, doing="Reading the queue")
        try:
            out = project_lead.turn(name)
            _finish(name)
            return out
        except (Exception, SystemExit) as e:  # noqa: BLE001 - a failed turn is logged and scheduled again
            _write(name, {"kind": "lead", "status": "failed", "note": _why(e), "read": 0})
            _finish(name, _why(e))
            return {"note": _why(e), "tasks": []}
        finally:
            update(name, doing="")


def _turn(name: str, lead, worker, refresh) -> dict:
    """Refresh knowledge, let the lead pick tasks, run each worker, log all of it."""
    cfg, d = load(name), root() / name
    ws = d / "workspace"
    if refresh:
        try:  # a turn still runs if the knowledge hub can't be reached
            refresh(ws, cfg["plan"])
        except Exception as e:  # noqa: BLE001
            print(f"{name}: could not load knowledge: {e}"[:300])
    rows = log(name, 30)
    past = "\n".join(seen(r) for r in rows if r["kind"] != "person") or "(nothing yet)"
    last_lead = max((i for i, r in enumerate(rows) if r["kind"] == "lead" and r.get("status") == "ok"), default=-1)
    said = [(f"{r['from']} (agent): " if r.get("from") else "") + r["text"]
            for r in rows[last_lead + 1:] if r["kind"] == "person"]
    others = "\n".join(f"- {c['name']}: {c['goal'][:160]} | last note: {next((r.get('note', '') for r in reversed(log(c['name'], 10)) if r['kind'] == 'lead'), '')[:200]}"
                       for c in _all() if c["name"] != name) or "(none)"
    files = "\n".join(str(p.relative_to(ws)) for p in sorted(ws.rglob("*")) if p.is_file()
                      and not p.name.startswith("."))[:3000] or "(empty)"
    system = LEAD.format(n=WORKERS) + ("\n\n" + _instructions(cfg) if cfg.get("template") else "")
    prompt = f"Goal: {cfg['goal']}\n\nWork so far:\n{past}\n\nWorkspace files:\n{files}\n\nOther agents:\n{others}"
    if said:  # the person's messages come first; answer them in the note and act on them in the tasks
        prompt = "Messages from the person since your last turn:\n" + "\n".join(f"- {t}" for t in said) + "\n\n" + prompt
    update(name, last=time.time(), next=time.time() + cfg["every"] * 60)  # not due again while it runs
    try:
        plan = _plan_json(lead(cfg["plan"], system, prompt, ws, model(cfg)))
    except Exception as e:  # noqa: BLE001 - a failed turn is logged and scheduled again
        _write(name, {"kind": "lead", "status": "failed", "note": _why(e)})
        _finish(name, _why(e))
        return {"note": _why(e), "tasks": []}
    tasks = [t for t in plan.get("tasks", []) if isinstance(t, dict) and t.get("prompt")][:WORKERS]
    _write(name, {"kind": "lead", "status": "ok", "note": plan.get("note", ""), "tasks": len(tasks)})
    limited = ""
    for t in tasks:
        if t.get("agent"):  # a message to another agent, read on its next turn
            ok = t["agent"] != name and (root() / t["agent"] / "agent.json").exists()
            if ok:
                _write(t["agent"], {"kind": "person", "from": name, "text": t["prompt"]})
            _write(name, {"kind": "worker", "title": f"Asked {t['agent']}: {t.get('title', '')}", "prompt": t["prompt"],
                          "status": "done" if ok else "failed", "result": "" if ok else "no agent by that name", "seconds": 0})
            continue
        start = time.time()
        try:
            out = worker(cfg["plan"], t["prompt"] + WORKER_END, ws, model(cfg))
            status, out = outcome(out)
        except Exception as e:  # noqa: BLE001 - one failed worker does not stop the others
            out, status = _why(e), "failed"
            limited = out if limit_event(_tool(cfg), out) else ""
        _write(name, {"kind": "worker", "title": t.get("title", ""), "prompt": t["prompt"], "status": status,
                      "result": out, "seconds": round(time.time() - start)})
        if limited:  # the rest would fail the same way; the next turn picks them up
            break
    _finish(name, limited)
    return {"note": plan.get("note", ""), "tasks": [t.get("title", "") for t in tasks]}


def say(name: str, text: str, **kw) -> dict:
    """A message from the person: logged, then a turn right away so the agent answers it."""
    load(name)
    _write(name, {"kind": "person", "text": text.strip()})
    return turn(name, **kw)


def _all() -> list[dict]:
    return [json.loads(p.read_text()) for p in sorted(root().glob("*/agent.json"))]


def due(now: float | None = None) -> list[str]:
    """Agents whose next turn is due, leaving out paused ones."""
    now = now or time.time()
    return [c["name"] for c in _all() if not c.get("paused") and now >= _next(c)]


def _next(cfg: dict) -> float:
    return cfg.get("next", cfg.get("last", 0) + cfg["every"] * 60)


def overview() -> list[dict]:
    """Each agent for the app, with its state. `closed` says turns also run while the app is closed."""
    closed = (Path.home() / "Library" / "LaunchAgents" / "dev.gyoza.daytime.plist").exists()
    out = []
    for c in _all():
        rows = log(c["name"])
        leads = [r for r in rows if r["kind"] == "lead"]
        good = next((r["at"] for r in reversed(leads) if r["status"] == "ok"), 0)
        error = leads[-1]["note"] if leads and leads[-1]["status"] == "failed" else ""
        with _one_turn(c["name"]) as free:
            doing = "" if free else c.get("doing") or "Working"
        out.append({"good": good, "error": error, "limit": 0, **c, "next": _next(c) if c.get("last") else 0,
                    "model": model(c), "closed": closed, "doing": doing,
                    "workspace": str(root() / c["name"] / "workspace"), "log": rows[-40:]})
    return out
