"""Persistent agents: a long-lived lead agent per goal that, each turn, picks a few tasks and runs
each as a small worker on the person's own plan, inside the agent's workspace.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path

from knowledge_factory import subscription

WORKERS = 3
WORKER_TOOLS = "Read,Write,Edit,Grep,Glob,WebSearch,WebFetch"
LEAD = """You lead a long-running agent. Your goal and the work so far are below.
Pick the next tasks that move the goal forward, at most {n}. Each task is done by a fresh worker
agent that can read and write files in the workspace and search the web, and sees only your
prompt, so write each prompt complete. When the goal is met or nothing is useful now, give no tasks.
Reply with JSON only: {{"note": "one line on where things stand", "tasks": [{{"title": "...", "prompt": "..."}}]}}"""


def root() -> Path:
    return Path.home() / ".gyoza" / "agents"


def new(name: str, goal: str, every: int = 60, plan: str = "claude-code", template: str = "") -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", name):
        raise ValueError("name: lowercase letters, digits and dashes")
    d = root() / name
    (d / "workspace").mkdir(parents=True, exist_ok=True)
    (d / "agent.json").write_text(json.dumps({"name": name, "goal": goal, "every": every, "plan": plan,
                                              "template": str(Path(template).expanduser()) if template else "",
                                              "created": time.time()}, indent=2))
    return d


def load(name: str) -> dict:
    return json.loads((root() / name / "agent.json").read_text())


def log(name: str, limit: int | None = None) -> list[dict]:
    p = root() / name / "log.jsonl"
    rows = [json.loads(ln) for ln in p.read_text().splitlines() if ln.strip()] if p.exists() else []
    return rows[-limit:] if limit else rows


def _write(name: str, row: dict) -> None:
    with (root() / name / "log.jsonl").open("a") as f:
        f.write(json.dumps({"at": time.time(), **row}) + "\n")


def _instructions(cfg: dict) -> str:
    t = Path(cfg["template"]) if cfg.get("template") else None
    if not t or not t.exists():
        return ""
    parts = [(t / "instructions.md").read_text()] if (t / "instructions.md").exists() else []
    parts += [f"Skill {p.parent.name}:\n{p.read_text()}" for p in sorted(t.glob("skills/*/SKILL.md"))]
    return "\n\n".join(parts)


def _lead(plan: str, system: str, prompt: str, cwd: Path) -> str:
    return subscription.ask(plan, prompt, system=system, cwd=str(cwd))["result"]


def _worker(plan: str, prompt: str, cwd: Path) -> str:
    """One worker on the person's plan, able to change files only inside the workspace."""
    if plan == "codex":
        return subscription.codex(prompt, cwd=str(cwd), sandbox="workspace-write", timeout=1200)["result"][-4000:]
    out = subscription.claude(prompt, cwd=str(cwd), timeout=1200,
                              extra=["--tools", WORKER_TOOLS, "--allowedTools", WORKER_TOOLS, "--permission-mode", "acceptEdits"])
    return str(out.get("result", ""))[-4000:]


def _plan_json(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.DOTALL)
    try:
        return json.loads(m.group(0)) if m else {}
    except json.JSONDecodeError:
        return {}


def turn(name: str, lead=_lead, worker=_worker, refresh=None) -> dict:
    """One turn: refresh knowledge, let the lead pick tasks, run each worker, log all of it."""
    cfg, d = load(name), root() / name
    ws = d / "workspace"
    if refresh:
        refresh(ws, cfg["plan"])
    rows = log(name, 30)
    past = "\n".join(f"- {r['kind']}: {r.get('title') or r.get('note', '')} [{r.get('status', '')}]"
                     for r in rows if r["kind"] != "person") or "(nothing yet)"
    last_lead = max((i for i, r in enumerate(rows) if r["kind"] == "lead"), default=-1)
    said = [r["text"] for r in rows[last_lead + 1:] if r["kind"] == "person"]
    files = "\n".join(str(p.relative_to(ws)) for p in sorted(ws.rglob("*")) if p.is_file()
                      and not p.name.startswith("."))[:3000] or "(empty)"
    system = LEAD.format(n=WORKERS) + ("\n\n" + _instructions(cfg) if cfg.get("template") else "")
    prompt = f"Goal: {cfg['goal']}\n\nWork so far:\n{past}\n\nWorkspace files:\n{files}"
    if said:  # the person's messages come first; answer them in the note and act on them in the tasks
        prompt = "Messages from the person since your last turn:\n" + "\n".join(f"- {t}" for t in said) + "\n\n" + prompt
    (d / "agent.json").write_text(json.dumps({**cfg, "last": time.time()}, indent=2))  # a failed turn waits too
    try:
        plan = _plan_json(lead(cfg["plan"], system, prompt, ws))
    except Exception as e:  # noqa: BLE001 - a failed turn is logged, and the next turn tries again
        _write(name, {"kind": "lead", "status": "failed", "note": str(e)[:300]})
        return {"note": str(e)[:300], "tasks": []}
    tasks = [t for t in plan.get("tasks", []) if isinstance(t, dict) and t.get("prompt")][:WORKERS]
    _write(name, {"kind": "lead", "status": "ok", "note": plan.get("note", ""), "tasks": len(tasks)})
    for t in tasks:
        start = time.time()
        try:
            out, status = worker(cfg["plan"], t["prompt"], ws), "done"
        except Exception as e:  # noqa: BLE001 - one failed worker does not stop the others
            out, status = str(e)[:500], "failed"
        _write(name, {"kind": "worker", "title": t.get("title", ""), "prompt": t["prompt"], "status": status,
                      "result": out, "seconds": round(time.time() - start)})
    return {"note": plan.get("note", ""), "tasks": [t.get("title", "") for t in tasks]}


def say(name: str, text: str, **kw) -> dict:
    """A message from the person: logged, then a turn right away so the agent answers it."""
    load(name)
    _write(name, {"kind": "person", "text": text.strip()})
    return turn(name, **kw)


def _all() -> list[dict]:
    return [json.loads(p.read_text()) for p in sorted(root().glob("*/agent.json"))]


def due(now: float | None = None) -> list[str]:
    """Agents whose next turn is due: `every` minutes after their last turn."""
    now = now or time.time()
    return [c["name"] for c in _all() if now - c.get("last", 0) >= c["every"] * 60]


def overview() -> list[dict]:
    return [{**c, "log": log(c["name"], 40)} for c in _all()]
