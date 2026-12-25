"""A chat run keeps every result the agent reports, so a later notice cannot wipe its tokens or status."""

import io
import json
import os
import subprocess
from pathlib import Path

from gyoza import chat, git, tickets


def _ticket(tmp_path, monkeypatch):
    """A ticket in its own copy, with a stand-in `claude` on PATH."""
    repo, bins = tmp_path / "app", tmp_path / "bin"
    repo.mkdir()
    bins.mkdir()
    for args in (["init", "-qb", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    monkeypatch.setattr(chat, "LIMITS", tmp_path / "limits.json")
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})
    tickets.add(str(repo), "Fix the title")
    tickets.begin("APP-1")
    return bins


def _claude(bins, *events, code=0):
    lines = "\n".join(json.dumps(e) for e in events)
    (bins / "claude").write_text(f"#!/bin/sh\ncat <<'END'\n{lines}\nEND\nexit {code}\n")
    (bins / "claude").chmod(0o755)


def _run():
    out = io.StringIO()
    tickets.run("APP-1", "claude", out=out)
    done = json.loads(out.getvalue().splitlines()[-1])
    return done, tickets.all_tickets()[0]["runs"][-1]


def test_tokens_time_and_cost_add_up_across_results(tmp_path, monkeypatch):
    bins = _ticket(tmp_path, monkeypatch)
    _claude(bins,
            {"type": "system", "subtype": "init", "session_id": "cl"},
            {"type": "result", "subtype": "success", "duration_ms": 1_000, "modelUsage": {"claude-opus-5-6": {}},
             "usage": {"input_tokens": 100_000, "output_tokens": 2_000}},
            {"type": "result", "subtype": "success", "duration_ms": 500, "modelUsage": {"claude-opus-5-6": {}},
             "usage": {"input_tokens": 50_000, "output_tokens": 1_000}})
    done, run = _run()
    assert done["tokens"]["in"] == 150_000 and done["tokens"]["out"] == 3_000
    assert done["ms"] == 1_500 and done["value_usd"] == 0.66
    assert run["in"] == 150_000 and run["out"] == 3_000 and run["ms"] == 1_500


def test_a_limit_stays_on_the_run_after_a_later_success_result(tmp_path, monkeypatch):
    bins = _ticket(tmp_path, monkeypatch)
    text = "You've hit your 5-hour limit · resets 5:30am (Asia/Calcutta)"
    _claude(bins,
            {"type": "system", "subtype": "init", "session_id": "cl"},
            {"type": "result", "subtype": "success", "duration_ms": 800_000, "total_cost_usd": 0.20,
             "usage": {"input_tokens": 12, "output_tokens": 4}},
            {"type": "result", "subtype": "success", "is_error": True, "result": text, "duration_ms": 20,
             "usage": {"input_tokens": 0, "output_tokens": 0}},
            {"type": "result", "subtype": "success", "duration_ms": 15, "total_cost_usd": 0,
             "usage": {"input_tokens": 0, "output_tokens": 0}},
            code=1)
    done, run = _run()
    assert not done["ok"] and done["limit"].startswith("Claude: limit reached")
    assert done["tokens"]["in"] == 12 and done["tokens"]["out"] == 4 and done["ms"] == 800_035
    assert run["failed"] and run["limit"] and run["in"] == 12 and run["out"] == 4


def test_the_box_on_every_page_has_only_the_apps_own_tools(tmp_path, monkeypatch):
    import asyncio

    from gyoza import ask, tickets

    call = chat.command("claude", str(tmp_path), "They are looking at: Home", asked=True)
    assert call[call.index("--tools") + 1] == "" and "--strict-mcp-config" in call
    assert "shell_tool" in chat.command("codex", str(tmp_path), "x", asked=True)

    old = {"id": "APP-1", "status": "todo", "project": "/app", "title": "Fix login", "body": "", "updated": 1}  # saved before notes
    monkeypatch.setattr(tickets, "all_tickets", lambda project="": [old])
    say = lambda name, **kw: str(asyncio.run(ask.server().call_tool(name, kw)))  # noqa: E731
    assert "APP-1" in say("find_tickets", words="login")
    assert "No ticket" in say("run_ticket", id="APP-2")
