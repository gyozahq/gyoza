"""A persistent agent's turn and a project lead's turn, end to end, with the models replaced by stand-ins."""

import os
import subprocess
from pathlib import Path

from gyoza import agents, chat, cli, git, lead, tickets


def test_a_persistent_agent_plans_runs_its_workers_and_remembers_what_it_did(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    assert cli.main(["agent", "new", "scout", "--goal", "Write a one-page brief on fiscal years.", "--every", "30"]) == 0
    seen = []

    def lead(plan, system, prompt, cwd):
        seen.append(prompt)
        return '{"note": "starting", "tasks": [{"title": "draft", "prompt": "Write brief.md"}]}' if len(seen) == 1 \
            else '{"note": "done", "tasks": []}'

    def worker(plan, prompt, cwd):
        (cwd / "brief.md").write_text("FY runs July to June.")
        return "wrote brief.md"

    assert agents.turn("scout", lead, worker)["tasks"] == ["draft"]
    assert agents.due() == []  # it waits 30 minutes before its next turn
    assert agents.turn("scout", lead, worker)["tasks"] == []
    assert "draft [done]" in seen[1] and "brief.md" in seen[1]  # the second turn sees the first one's work

    # Threads and workers start without the variables of Gyoza's own process, which keeps them itself.
    monkeypatch.setenv("PYTHONPATH", "/gyoza/src")
    monkeypatch.setenv("GYOZA_BIN", "/gyoza/bin")
    printed = ["sh", "-c", 'echo "[$PYTHONPATH$GYOZA_BIN]"']
    monkeypatch.setattr(agents.subscription, "claude", lambda *a, **kw: {"result": subprocess.check_output(printed, text=True)})
    assert subprocess.check_output(printed, text=True, env=chat._env()) == "[]\n"
    assert agents._worker("claude-code", "print them", tmp_path) == "[]\n"
    assert os.environ["PYTHONPATH"] == "/gyoza/src"


def test_a_lead_merges_what_passes_review_starts_runs_within_its_cap_and_files_tickets(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True, text=True).stdout  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "t")
    run("commit", "-qm", "init", "--allow-empty")
    for title in ("Finished", "Next", "Later"):
        tickets.add(str(repo), title)
    copy = Path(tickets.begin("APP-1")["copy"])
    (copy / "done.txt").write_text("work, not committed\n")
    tickets.update("APP-1", status="review", agent="claude")
    assert cli.main(["agent", "new", "app-lead", "--project", str(repo), "--runs", "1"]) == 0

    plan = ('{"note": "go", "actions": [{"do": "run", "ticket": "APP-2"}, {"do": "run", "ticket": "APP-3"},'
            ' {"do": "review", "ticket": "APP-1"}, {"do": "file", "title": "Broken thing"}]}')
    started = []
    lead.turn("app-lead", lead=lambda *a: plan, spawn=lambda *a: started.append(a),
              reviewer=lambda *a: 'Looks right.\n{"ok": true, "ran": "pytest: 1 passed", "notes": ""}')
    by = {t["id"]: t["status"] for t in tickets.all_tickets()}
    assert by == {"APP-1": "done", "APP-2": "doing", "APP-3": "todo", "APP-4": "todo"}
    assert (repo / "done.txt").exists() and "Finished (APP-1)" in run("log", "--oneline")  # committed, then merged
    assert started == [("APP-2", "claude", "sonnet", "")]  # one run at once, on the cheap model
    assert cli.main(["agent", "pause", "app-lead"]) == 0 and "app-lead" not in agents.due()
