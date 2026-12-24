"""A persistent agent's turn, end to end, with its lead and workers replaced by stand-ins."""

from pathlib import Path

from gyoza import agents


def test_a_persistent_agent_plans_runs_its_workers_and_remembers_what_it_did(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    agents.new("scout", "Write a one-page brief on fiscal years.", every=30)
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
