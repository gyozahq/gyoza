"""The app's projects come from the person's own Claude Code and Codex session files, grouped by folder."""

import json
import os

from knowledge_factory import importer

from gyoza import chat, cli, local, tickets


def test_chats_from_both_tools_group_under_their_project_folder(monkeypatch, tmp_path):
    claude, codex = tmp_path / "claude", tmp_path / "codex"
    (claude / "-site").mkdir(parents=True)
    (codex / "2026/12/24").mkdir(parents=True)
    (claude / "-site/a.jsonl").write_text(json.dumps(
        {"type": "user", "cwd": str(tmp_path / "site"), "message": {"content": "fix the header"}}) + "\n")
    (codex / "2026/12/24/b.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "session_meta", "payload": {"cwd": str(tmp_path / "site")}},
        {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"text": "add a footer"}]}}]) + "\n")
    (tmp_path / "site").mkdir()
    monkeypatch.setattr(local, "TEMP", ())  # pytest folders live in a temp folder
    monkeypatch.setattr(importer, "ROOT", claude)
    monkeypatch.setattr(importer, "CODEX_ROOT", codex)
    monkeypatch.setattr(local, "ADDED", tmp_path / ".gyoza" / "projects.jsonl")
    monkeypatch.setattr(tickets, "FILE", tmp_path / ".gyoza" / "tickets.json")
    added, board = tmp_path / "added", tmp_path / "board"
    added.mkdir()
    board.mkdir()
    cli.add_project(str(added))
    cli.add_project(str(added))
    cli.add_project(str(tmp_path / "site"))
    tickets.add(str(board), "First ticket")
    tickets.add(str(tmp_path / "site"), "Update the site")
    site, empty, ticketed = local.projects()
    assert [(p["path"], p["chats"]) for p in (empty, ticketed)] == [(str(added), []), (str(board), [])]
    assert tickets.all_tickets(ticketed["path"])[0]["title"] == "First ticket"
    assert site["name"] == "site" and {c["tool"] for c in site["chats"]} == {"claude", "codex"}
    assert local.chat(site["chats"][0]["id"])["turns"][0]["request"] in ("fix the header", "add a footer")
    assert local.chat("claude:/etc/passwd")["turns"] == []

    edit = chat.command("claude", site["path"], "run the tests", access="edit")
    assert json.loads(edit[edit.index("--settings") + 1])["sandbox"]["enabled"] is True
    assert "--settings" not in chat.command("claude", site["path"], "plan the change", access="plan")

    # A chat is live while its file is being written, and is read again only once the file has changed.
    first, second = site["chats"]
    path = first["id"].split(":", 1)[1]
    os.utime(path, (first["time"] - 60,) * 2)
    assert [c["id"] for c in local.live()] == [second["id"]]
    seen = local.chat(first["id"])["time"]
    assert local.chat(first["id"], seen)["same"]
    os.utime(path)
    assert local.chat(first["id"], seen)["turns"]
