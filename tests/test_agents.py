"""A persistent agent's turn, end to end, with its lead and workers replaced by stand-ins."""

import os
import subprocess
import time
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from gyoza import agents, chat, cli


def test_a_persistent_agent_plans_runs_its_workers_and_remembers_what_it_did(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    agents.new("scout", "Write a one-page brief on fiscal years.", every=30)
    seen = []

    def lead(plan, system, prompt, cwd, model):
        assert model == "sonnet"
        seen.append(prompt)
        return '{"note": "starting", "tasks": [{"title": "draft", "prompt": "Write brief.md"}]}' if len(seen) == 1 \
            else '{"note": "done", "tasks": []}'

    def worker(plan, prompt, cwd, model):
        (cwd / "brief.md").write_text("FY runs July to June.")
        return "wrote brief.md"

    assert agents.turn("scout", lead, worker)["tasks"] == ["draft"]
    assert agents.due() == []  # it waits 30 minutes before its next turn
    assert agents.turn("scout", lead, worker)["tasks"] == []
    assert "draft [done]" in seen[1] and "brief.md" in seen[1]  # the second turn sees the first one's work

    # A turn stopped by the plan's limit is shown, keeps the person's message, and runs again after the reset.
    reset = (datetime.now() + timedelta(hours=2)).replace(second=0, microsecond=0)

    zone = str(Path("/etc/localtime").resolve()).split("zoneinfo/")[-1]

    def limited(*_):
        raise RuntimeError(f"You've hit your 5-hour limit \u00b7 resets {reset:%I:%M%p}".lower() + f" ({zone})")

    agents.say("scout", "Add the tax year too.", lead=limited, worker=worker)
    state = agents.overview()[0]
    assert (state["limit"], state["next"]) == (reset.timestamp(), pytest.approx(reset.timestamp() + 60, abs=5))
    assert state["good"] and "5-hour limit" in state["error"]
    assert agents.due(reset.timestamp()) == [] and agents.due(reset.timestamp() + 70) == ["scout"]
    assert cli.main(["agent", "model", "scout", "opus"]) == 0 and agents.overview()[0]["model"] == "opus"
    ran = []
    monkeypatch.setattr(agents, "turn", lambda name, **kw: ran.append(name) or {"note": "", "tasks": []})
    assert cli.main(["agent", "turn", "scout"]) == 0 and ran == ["scout"]  # runs by name, due or not
    monkeypatch.undo()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    # Any other failure is retried once soon, then waits its usual time.
    def broken(*_):
        raise RuntimeError("no network")

    for wait in (300, 1800):
        agents.turn("scout", broken, worker)
        assert "Add the tax year too." in str(agents.log("scout"))
        assert agents.overview()[0]["next"] == pytest.approx(time.time() + wait, abs=5)

    # Threads and workers start without the variables of Gyoza's own process, which keeps them itself.
    monkeypatch.setenv("PYTHONPATH", "/gyoza/src")
    monkeypatch.setenv("GYOZA_BIN", "/gyoza/bin")
    printed = ["sh", "-c", 'echo "[$PYTHONPATH$GYOZA_BIN]"']
    monkeypatch.setattr(agents.subscription, "claude", lambda *a, **kw: {"result": subprocess.check_output(printed, text=True)})
    assert subprocess.check_output(printed, text=True, env=chat._env()) == "[]\n"
    assert agents._worker("claude-code", "print them", tmp_path) == "[]\n"
    assert os.environ["PYTHONPATH"] == "/gyoza/src"
