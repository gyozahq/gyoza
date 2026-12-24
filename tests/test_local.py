"""The app's projects come from the person's own Claude Code and Codex session files, grouped by folder."""

import base64
import io
import json
import os
import time
from datetime import UTC, datetime
from pathlib import Path

from knowledge_factory import importer

from gyoza import chat, cli, images, local, tickets, web


def _session_home(monkeypatch, tmp_path):
    """A Claude Code folder the project list will read, with temp folders treated as real projects."""
    claude = tmp_path / "claude"
    (claude / "-site").mkdir(parents=True)
    (tmp_path / "site").mkdir()
    monkeypatch.setattr(local, "TEMP", ())
    monkeypatch.setattr(importer, "ROOT", claude)
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    monkeypatch.setattr(local, "ADDED", tmp_path / ".gyoza" / "projects.jsonl")
    monkeypatch.setattr(tickets, "FILE", tmp_path / ".gyoza" / "tickets.json")
    return claude


def test_chats_from_both_tools_group_under_their_project_folder(monkeypatch, tmp_path, capsys):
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
    box = json.loads(edit[edit.index("--settings") + 1])["sandbox"]
    assert box["enabled"] is True and "~/.local/share/uv/python" in box["filesystem"]["allowRead"]
    assert "--settings" not in chat.command("claude", site["path"], "plan the change", access="plan")

    # A pasted image is saved, Codex gets it directly, and Claude may read its folder and no other attachment's.
    monkeypatch.setattr(chat, "PASTED", tmp_path / ".gyoza" / "attachments")
    png = b"\x89PNG\r\n\x1a\n" + b"x" * 2_000_000
    monkeypatch.setattr("sys.stdin", io.StringIO(base64.b64encode(png).decode()))
    capsys.readouterr()
    assert web.allowed(["attach-image"]) and cli.main(["attach-image"]) == 0
    shot = json.loads(capsys.readouterr().out)["path"]
    assert open(shot, "rb").read() == png
    claude_cmd = chat.command("claude", site["path"], "look", attach=[shot, "/other/a.png"])
    assert claude_cmd.count("--add-dir") == 1 and claude_cmd[claude_cmd.index("--add-dir") + 1] == os.path.dirname(shot)
    assert f"--image={shot}" in chat.command("codex", site["path"], "look", attach=[shot])

    # Images show with the message, the tool call or the closing text they belong to, as paths the page can load.
    monkeypatch.setattr(images, "SAVED", tmp_path / ".gyoza" / "images")
    small = base64.b64encode(b"\x89PNG\r\n\x1a\nsmall").decode()
    drawn, old = tmp_path / "site" / "my chart.png", tmp_path / "site" / "old.png"
    drawn.write_bytes(png)
    old.write_bytes(png)
    os.utime(old, (1, 1))
    at = [datetime.fromtimestamp(drawn.stat().st_mtime + s, UTC).isoformat() for s in (-5, 1)]
    inline = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": small}}

    def agent(*blocks):
        return {"type": "assistant", "timestamp": at[1], "message": {"content": list(blocks)}}

    def result(i, c):
        return {"type": "user", "timestamp": at[1], "message": {"content": [{"type": "tool_result", "tool_use_id": i, "content": c}]}}

    shoot = agent({"type": "tool_use", "id": "1", "name": "screenshot", "input": {}})
    (claude / "-site/c.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "user", "timestamp": at[0], "cwd": site["path"], "message": {"content": f"look{images.ATTACHED}- {shot}\n- /a/notes.txt"}},
        shoot, result("1", [inline]),
        agent({"type": "tool_use", "id": "2", "name": "Bash", "input": {"command": "plot 'my chart.png'; cat old.png"}}), result("2", "ok"),
        agent({"type": "text", "text": "See `my chart.png`, not old.png."})]))
    turn = local.chat(f"claude:{claude}/-site/c.jsonl")["turns"][0]
    assert turn["images"] == [shot] and turn["request"] == f"look{images.ATTACHED}- /a/notes.txt"
    screen, plot, said = turn["steps"]
    assert open(screen["images"][0], "rb").read() == base64.b64decode(small)
    assert plot["images"] == said["images"] == [str(drawn)]
    (codex / "2026/12/24/d.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "session_meta", "payload": {"cwd": site["path"]}},
        {"type": "response_item", "timestamp": at[0], "payload": {"type": "message", "role": "user", "content": [
            {"type": "input_text", "text": "<image name=[Image #1]>"}, {"type": "input_image", "image_url": f"data:image/png;base64,{small}"},
            {"type": "input_text", "text": "</image>"}, {"type": "input_text", "text": "look"}]}},
        {"type": "event_msg", "timestamp": at[1], "payload": {"type": "item_completed", "item": {"type": "ImageView", "path": str(old)}}}]))
    turn = local.chat(f"codex:{codex}/2026/12/24/d.jsonl")["turns"][0]
    assert turn["request"] == "look" and turn["images"] == screen["images"] and turn["steps"][0]["images"] == [str(old)]
    live, calls = [e for d in (shoot, result("1", [inline])) for e in chat._claude(d)], {}
    for e in live:
        chat.add_images(e, calls, set(), site["path"], 0)
    assert live[1]["images"] == screen["images"] and "result" not in live[1]
    assert cli.main(["view", "image", screen["images"][0]]) == 0
    assert json.loads(capsys.readouterr().out)["src"] == f"data:image/png;base64,{small}"
    assert cli.main(["view", "image", str(claude / "-site/c.jsonl")]) == 1
    os.remove(claude / "-site/c.jsonl")
    os.remove(codex / "2026/12/24/d.jsonl")

    # A chat is live while its file is being written, and is read again only once the file has changed.
    first, second = site["chats"]
    path = first["id"].split(":", 1)[1]
    os.utime(path, (first["time"] - 60,) * 2)
    assert [c["id"] for c in local.live()] == [second["id"]]
    seen = local.chat(first["id"])["time"]
    assert local.chat(first["id"], seen)["same"]
    os.utime(path)
    assert local.chat(first["id"], seen)["turns"]


def test_default_project_load_keeps_the_60_day_window(monkeypatch, tmp_path, capsys):
    claude = _session_home(monkeypatch, tmp_path)
    site = tmp_path / "site"
    recent, old = claude / "-site/recent.jsonl", claude / "-site/old.jsonl"
    recent.write_text(json.dumps({"type": "user", "cwd": str(site), "message": {"content": "recent work"}}) + "\n")
    old.write_text(json.dumps({"type": "user", "cwd": str(site), "message": {"content": "ancient work"}}) + "\n")
    os.utime(old, (time.time() - 90 * 86400,) * 2)
    opened = []
    real = Path.open

    def spy(self, *a, **k):
        opened.append(Path(self))
        return real(self, *a, **k)

    monkeypatch.setattr(Path, "open", spy)
    listed = local.projects()
    ids = [c["id"] for p in listed for c in p["chats"]]
    assert f"claude:{recent}" in ids and f"claude:{old}" not in ids
    assert recent in opened and old not in opened
    opened.clear()
    assert cli.main(["view", "projects"]) == 0
    shown = json.loads(capsys.readouterr().out)
    assert [c["id"] for p in shown for c in p["chats"]] == ids
    assert old not in opened


def test_show_older_opens_and_search_finds_threads_past_60_days(monkeypatch, tmp_path, capsys):
    claude = _session_home(monkeypatch, tmp_path)
    site = tmp_path / "site"
    recent, old = claude / "-site/recent.jsonl", claude / "-site/old.jsonl"
    recent.write_text(json.dumps({"type": "user", "cwd": str(site), "message": {"content": "recent work"}}) + "\n")
    old.write_text(json.dumps({"type": "user", "cwd": str(site), "message": {"content": "find the old lantern"}}) + "\n")
    os.utime(old, (time.time() - 90 * 86400,) * 2)
    older_id = f"claude:{old}"
    assert older_id not in [c["id"] for p in local.projects() for c in p["chats"]]
    assert older_id in [c["id"] for p in local.projects(0) for c in p["chats"]]
    assert cli.main(["view", "projects", "all"]) == 0
    shown = json.loads(capsys.readouterr().out)
    assert older_id in [c["id"] for p in shown for c in p["chats"]]
    assert local.chat(older_id)["turns"][0]["request"] == "find the old lantern"
    assert cli.main(["view", "chat", older_id]) == 0
    assert json.loads(capsys.readouterr().out)["turns"][0]["request"] == "find the old lantern"
    hits = local.search("old lantern")
    assert hits and hits[0]["id"] == older_id and "old lantern" in hits[0]["snippet"]
    assert cli.main(["search", "old lantern"]) == 0
    assert json.loads(capsys.readouterr().out)[0]["id"] == older_id
    assert web.allowed(["view", "projects", "all"]) and web.allowed(["search", "old lantern"])
