"""Slash-command turns reopen as the text the person typed, and the `/` list only offers commands that work."""

import json

from knowledge_factory import importer

from gyoza import cli, commands, local, tickets, web


def test_command_turn_shows_as_the_slash_command_when_the_thread_is_reopened(monkeypatch, tmp_path):
    claude = tmp_path / "claude"
    (claude / "-site").mkdir(parents=True)
    site = tmp_path / "site"
    site.mkdir()
    chat = claude / "-site/skill.jsonl"
    chat.write_text("\n".join(json.dumps(d) for d in [
        {"type": "user", "cwd": str(site), "message": {"content":
            "<command-name>/code-review</command-name>\n<command-message>code-review</command-message>\n<command-args>the header</command-args>"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Looks fine."}]}},
        {"type": "user", "cwd": str(site), "message": {"content":
            "<local-command-stdout>hidden</local-command-stdout>"}},
    ]) + "\n")
    monkeypatch.setattr(local, "TEMP", ())
    monkeypatch.setattr(importer, "ROOT", claude)
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    monkeypatch.setattr(local, "ADDED", tmp_path / ".gyoza" / "projects.jsonl")
    monkeypatch.setattr(tickets, "FILE", tmp_path / ".gyoza" / "tickets.json")
    found = local.projects()[0]["chats"][0]
    assert found["title"] == "/code-review the header"
    turns = local.chat(found["id"])["turns"]
    assert [t["request"] for t in turns] == ["/code-review the header"]
    assert turns[0]["steps"][0]["text"] == "Looks fine."


def test_commands_lists_project_skills_and_skips_terminal_only_ones(monkeypatch, tmp_path, capsys):
    site = tmp_path / "site"
    (site / ".claude" / "skills" / "ship").mkdir(parents=True)
    (site / ".claude" / "skills" / "ship" / "SKILL.md").write_text("---\nname: ship\ndescription: Cut a release\n---\nDo it.\n")
    (site / ".claude" / "commands").mkdir(parents=True)
    (site / ".claude" / "commands" / "notes.md").write_text("Write the notes.\n")
    (site / ".agents" / "skills" / "notes").mkdir(parents=True)
    (site / ".agents" / "skills" / "notes" / "SKILL.md").write_text("---\nname: notes\ndescription: Write notes\n---\n")
    monkeypatch.setattr(commands.Path, "home", lambda: tmp_path)
    listed = commands.listed(str(site), "claude")
    names = [c["name"] for c in listed]
    assert names[:6] == ["model", "access", "review", "compact", "fork", "rename"]
    assert "ship" in names and "notes" in names and "help" not in names and "resume" not in names
    assert next(c["insert"] for c in listed if c["name"] == "ship") == "/ship"
    codex = commands.listed(str(site), "codex")
    assert next(c["insert"] for c in codex if c["name"] == "notes") == "$notes"
    assert "compact" not in [c["name"] for c in codex]
    assert web.allowed(["view", "commands", str(site), "claude"])
    capsys.readouterr()
    assert cli.main(["view", "commands", str(site), "claude"]) == 0
    assert json.loads(capsys.readouterr().out)[0]["name"] == "model"
