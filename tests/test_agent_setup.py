"""A project's setup view lists the files agents load, without settings secrets, and a blocked hook is named."""

import json
from pathlib import Path

from gyoza import chat, cli, setup


def test_setup_lists_instruction_skill_subagent_and_hook_without_settings_secrets(tmp_path, monkeypatch, capsys):
    home, project = tmp_path / "home", tmp_path / "site"
    home.mkdir()
    project.mkdir()
    monkeypatch.setattr(Path, "home", lambda: home)
    (project / "CLAUDE.md").write_text("Use the site rules.")
    skill = project / ".claude" / "skills" / "review"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: review\ndescription: Review a change\n---\nLook at the diff.\n")
    agents = project / ".claude" / "agents"
    agents.mkdir(parents=True)
    (agents / "critic.md").write_text("---\nname: critic\n---\nFind mistakes.\n")
    hook = project / ".claude" / "hooks"
    hook.mkdir()
    (hook / "block.sh").write_text("#!/bin/sh\nexit 2\n")
    (project / ".claude" / "settings.json").write_text(json.dumps({
        "env": {"API_KEY": "secret-value-do-not-leak"},
        "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": str(hook / "block.sh"), "timeout": 9}]}]},
    }))
    (project / "AGENTS.md").write_text("Codex rules.")
    listed = setup.listed(str(project))
    dumped = json.dumps(listed)
    assert "secret-value-do-not-leak" not in dumped and "API_KEY" not in dumped and "timeout" not in dumped
    assert any(f["path"] == "CLAUDE.md" for f in listed["claude"]["instructions"])
    assert any(f["name"] == "review" and f["path"].endswith("SKILL.md") for f in listed["claude"]["skills"])
    assert any(f["name"] == "critic" for f in listed["claude"]["subagents"])
    hook_row = listed["claude"]["hooks"][0]
    assert hook_row["event"] == "PreToolUse" and hook_row["matcher"] == "Bash"
    assert hook_row["path"].endswith("block.sh")
    assert any(f["path"] == "AGENTS.md" for f in listed["codex"]["instructions"])
    assert cli.main(["view", "setup", str(project)]) == 0
    assert json.loads(capsys.readouterr().out)["claude"]["hooks"][0]["event"] == "PreToolUse"


def test_hook_block_or_failure_names_the_hook_in_the_thread():
    blocked = list(chat._claude({
        "type": "system", "subtype": "hook_response", "hook_event": "PreToolUse",
        "hook_name": "PreToolUse:Bash", "outcome": "error", "exit_code": 2,
        "stderr": "API_KEY=secret-value-do-not-leak",
    }, set()))
    assert blocked == [{"t": "error", "text": "PreToolUse:Bash blocked"}]
    failed = list(chat._codex({
        "type": "hook/completed",
        "run": {"eventName": "PreToolUse", "status": "failed", "status_message": "token=secret-value-do-not-leak"},
    }))
    assert failed == [{"t": "error", "text": "PreToolUse failed"}]
    started = list(chat._codex({"method": "hook/started", "run": {"eventName": "SessionStart", "status": "running"}}))
    assert started == []
    ok = list(chat._claude({
        "type": "system", "subtype": "hook_response", "hook_event": "SessionStart",
        "outcome": "success", "exit_code": 0, "output": "Print:\nMem0 Active | user=a | project=b",
    }, set()))
    assert ok == []
