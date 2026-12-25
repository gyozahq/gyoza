"""The app's projects come from the person's own Claude Code and Codex session files, grouped by folder."""

import base64
import io
import json
import os
from datetime import UTC, datetime

from knowledge_factory import importer

from gyoza import chat, cli, images, local, tickets, web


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
    # A banner that a session-start hook asks for is a setup step, not the reply.
    hooked, banner = set(), "Mem0 Active | user=a | project=b"
    list(chat._claude({"type": "system", "subtype": "hook_response", "hook_event": "SessionStart", "output": f"Print:\n{banner}"}, hooked))
    said = {"type": "assistant", "message": {"content": [{"type": "text", "text": f"{banner}\n\nDone."}]}}
    assert list(chat._claude(said, hooked)) == [{"t": "setup", "text": banner}, {"t": "text", "text": "Done."}]

    edit = chat.command("claude", site["path"], "run the tests", access="edit")
    box = json.loads(edit[edit.index("--settings") + 1])["sandbox"]
    assert box["enabled"] is True and "~/.local/share/uv/python" in box["filesystem"]["allowRead"]
    assert "--settings" not in chat.command("claude", site["path"], "plan the change", access="plan")
    # Chrome is off unless the thread turns it on, and then full access does not skip the checks.
    browsing = chat.command("claude", site["path"], "open the page", access="full", browser=True)
    assert "--chrome" in browsing and "auto" in browsing and "bypassPermissions" not in browsing and "--no-chrome" in edit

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
    live, calls = [e for d in (shoot, result("1", [inline])) for e in chat._claude(d, set())], {}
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

    # A thread of each tool can be renamed, pinned and archived, and its own file stays as it was.
    monkeypatch.setattr(local, "MARKS", tmp_path / ".gyoza" / "threads.json")
    for c in (first, second):
        own = local._file(c["id"])
        was, at_ = own.read_bytes(), own.stat().st_mtime
        os.utime(own, (1, 1))  # a pinned thread is listed however old it is
        assert web.allowed(["thread", c["id"], "pinned=on"])
        assert cli.main(["thread", c["id"], "title= New  name ", "pinned=on", "archived=on"]) == 0
        assert cli.main(["thread", c["id"], "archived="]) == 0
        kept = next(x for p in local.projects() for x in p["chats"] if x["id"] == c["id"])
        assert (kept["title"], kept["pinned"], "archived" in kept) == ("New name", True, False)
        assert local.chat(c["id"])["title"] == "New name"
        assert cli.main(["thread", c["id"], "title=", "pinned="]) == 0 and c["id"] not in local.marks()
        assert own.read_bytes() == was
        os.utime(own, (at_, at_))

    # An archive-only project is reachable from Show older and from a search inside the chat.
    archive = tmp_path / "archive"
    archive.mkdir()
    old = claude / "-site/archive.jsonl"
    old.write_text("\n".join(map(json.dumps, [
        {"type": "user", "cwd": str(archive), "message": {"content": "Plan the move"}},
        {"type": "assistant", "message": {"content": "Bring the blue folders"}},
    ])))
    os.utime(old, (1, 1))
    assert all(p["path"] != str(archive) for p in local.projects())
    capsys.readouterr()
    assert cli.main(["view", "projects", "--all"]) == 0
    project = next(p for p in json.loads(capsys.readouterr().out) if p["path"] == str(archive))
    thread, = project["chats"]
    assert local.chat(thread["id"])["turns"][0]["request"] == "Plan the move"
    assert cli.main(["search", "blue folders"]) == 0
    hit, = json.loads(capsys.readouterr().out)
    assert hit["id"] == thread["id"] and hit["snippet"] == "Bring the blue folders"


def test_resumed_replies_show_their_own_list_price_cost():
    """A resumed Claude result restates the session total; each reply should show only its own cost."""
    sonnet = "claude-sonnet-5"

    def done(usage, total):
        event, = chat._claude({"type": "result", "subtype": "success", "duration_ms": 8, "total_cost_usd": total,
                               "usage": usage, "modelUsage": {sonnet: {}}}, set())
        return event

    first = done({"input_tokens": 500_000, "output_tokens": 50_000, "cache_read_input_tokens": 0,
                  "cache_creation_input_tokens": 0}, 4.0)
    second = done({"input_tokens": 100_000, "output_tokens": 10_000, "cache_read_input_tokens": 400_000,
                   "cache_creation_input_tokens": 0}, 9.0)
    # Sonnet 5: $2/M input, $10/M output, $0.20/M cache read. Same rates a reopened thread uses.
    assert first["value_usd"] == 1.5
    assert second["value_usd"] == 0.38
    assert first["value_usd"] != 4.0 and second["value_usd"] != 9.0


def _chat_file(folder, path, turns):
    path.write_text("\n".join(json.dumps(d) for t in turns for d in t) + "\n")
    return f"claude:{path}"


def test_markdown_export_keeps_each_turn_of_a_thread(monkeypatch, tmp_path, capsys):
    claude = tmp_path / "claude"
    (claude / "-site").mkdir(parents=True)
    (tmp_path / "site").mkdir()
    monkeypatch.setattr(local, "TEMP", ())
    monkeypatch.setattr(importer, "ROOT", claude)
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    monkeypatch.setattr(local, "ADDED", tmp_path / ".gyoza" / "projects.jsonl")
    monkeypatch.setattr(tickets, "FILE", tmp_path / ".gyoza" / "tickets.json")
    chat_id = _chat_file(tmp_path / "site", claude / "-site/export.jsonl", [
        [{"type": "user", "cwd": str(tmp_path / "site"), "message": {"content": "Name the files"}},
         {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "1", "name": "Read", "input": {"file_path": "README.md"}}]}},
         {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "1", "content": "Gyoza notes"}]}},
         {"type": "assistant", "message": {"content": [{"type": "text", "text": "The first file is **README**."}]}}],
        [{"type": "user", "cwd": str(tmp_path / "site"), "message": {"content": "And the tests?"}},
         {"type": "assistant", "message": {"content": [{"type": "text", "text": "They live in `tests/`."}]}}],
    ])
    out = local.markdown(chat_id)
    text = out["markdown"]
    assert text.startswith("# Name the files\n")
    assert "## You\n\nName the files" in text and "The first file is **README**." in text
    assert "- Read: README.md" in text and "Gyoza notes" in text
    assert "## You\n\nAnd the tests?" in text and "They live in `tests/`." in text
    assert "Worked" not in text and "Remember" not in text
    capsys.readouterr()
    assert cli.main(["view", "markdown", chat_id]) == 0
    assert json.loads(capsys.readouterr().out)["markdown"] == text


def test_each_model_lists_only_the_thinking_levels_it_supports(monkeypatch):
    """The model menu reads thinking levels from each model, not from a shared list."""
    import subprocess
    from types import SimpleNamespace

    def run(cmd, **kw):
        out = ""
        if cmd[:3] == ("claude", "auth", "status"):
            out = json.dumps({"loggedIn": True, "subscriptionType": "max"})
        elif cmd[:3] == ("codex", "login", "status"):
            out = "Logged in using ChatGPT"
        elif cmd[:3] == ("codex", "debug", "models"):
            out = json.dumps({"models": [
                {"slug": "gpt-fast", "display_name": "Fast", "visibility": "list",
                 "supported_reasoning_levels": [{"effort": "low"}, {"effort": "medium"}]},
                {"slug": "gpt-deep", "display_name": "Deep", "visibility": "list",
                 "supported_reasoning_levels": ["low", "medium", "high", "xhigh"]},
                {"slug": "hidden", "visibility": "hide", "supported_reasoning_levels": ["max"]},
            ]})
        return SimpleNamespace(stdout=out, stderr="")

    monkeypatch.setattr(subprocess, "run", run)
    claude, codex = chat.models()
    assert all(m["efforts"] == ["low", "medium", "high", "xhigh", "max"] for m in claude["models"])
    assert [m["id"] for m in codex["models"]] == ["gpt-fast", "gpt-deep"]
    assert [m["efforts"] for m in codex["models"]] == [["low", "medium"], ["low", "medium", "high", "xhigh"]]
