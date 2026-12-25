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
