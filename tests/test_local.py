"""The app's projects come from the person's own Claude Code and Codex session files, grouped by folder."""

import base64
import io
import json
import os
from datetime import UTC, datetime
from pathlib import Path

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
    monkeypatch.setattr(local, "MARKS", tmp_path / ".gyoza" / "threads.json")
    monkeypatch.setattr(tickets, "FILE", tmp_path / ".gyoza" / "tickets.json")
    from gyoza import start

    monkeypatch.setattr(start, "FILE", tmp_path / ".gyoza" / "start.json")
    assert start.state() == {"seen": False, "skipped": False}
    assert cli.main(["view", "start"]) == 0 and json.loads(capsys.readouterr().out) == {"seen": False, "skipped": False}
    assert web.allowed(["view", "start"]) and web.allowed(["start", "seen"]) and web.allowed(["start", "skipped"]) and not web.allowed(["start", "other"])
    assert start.mark("skipped") == {"seen": False, "skipped": True}
    assert start.mark("seen") == {"seen": True, "skipped": True}
    start.FILE.unlink()  # an existing install with review tickets counts step 4 as done without a click
    added, board = tmp_path / "added", tmp_path / "board"
    added.mkdir()
    board.mkdir()
    assert cli.check_project(str(added)) == {"ok": True, "path": str(added)}
    assert cli.check_project("https://github.com/example/app")["ok"] is True
    for bad in ("", "Projects/app", str(tmp_path / "missing")):
        assert cli.check_project(bad)["ok"] is False and cli.check_project(bad)["error"]
    assert web.allowed(["project", "check", str(added)]) and not web.allowed(["project", "check"])
    cli.add_project(str(added))
    cli.add_project(str(added))
    cli.add_project(str(tmp_path / "site"))
    tickets.add(str(board), "First ticket")
    assert start.state() == {"seen": True, "skipped": False}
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

    assert "--settings" not in chat.command("claude", site["path"], "run the tests", access="edit")  # own thread
    edit = chat.command("claude", site["path"], "run the tests", access="edit", unattended=True)
    box = json.loads(edit[edit.index("--settings") + 1])["sandbox"]
    assert box["enabled"] is True and "~/.local/share/uv/python" in box["filesystem"]["allowRead"]
    assert not any("cargo" in p for p in box["filesystem"]["allowRead"])  # only a Rust project reads it
    assert "--settings" not in chat.command("claude", site["path"], "plan the change", access="plan")
    assert "--include-hook-events" in edit
    # Chrome follows Claude unless the thread sets it, and On keeps permission checks in full access.
    assert "--chrome" not in edit and "--no-chrome" not in edit
    browsing = chat.command("claude", site["path"], "open the page", access="full", browser="on")
    assert "--chrome" in browsing and "auto" in browsing and "bypassPermissions" not in browsing
    off = chat.command("claude", site["path"], "open the page", access="full", browser="off")
    assert "--no-chrome" in off and "bypassPermissions" in off and "--chrome" not in off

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
    os.utime(path, (first["time"] - 7200,) * 2)  # past the hour a message with no reply stays running
    assert [c["id"] for c in local.live()] == [second["id"]]

    # A reply that ended is done at once, and only work with no reply yet counts as running.
    (claude / "-site" / "finished.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "user", "cwd": site["path"], "message": {"content": "summarise the change"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done."}]}}]) + "\n")
    (claude / "-site" / "open-tool.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "user", "cwd": site["path"], "message": {"content": "run the tests"}},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}]}}]) + "\n")
    finished, open_tool = f"claude:{claude}/-site/finished.jsonl", f"claude:{claude}/-site/open-tool.jsonl"
    rows = {c["id"]: c for p in local.projects() for c in p["chats"]}
    assert rows[finished]["state"] == "done" and rows[open_tool]["state"] == "live"
    assert set(c["id"] for c in local.live()) == {open_tool, second["id"]}
    os.remove(claude / "-site" / "finished.jsonl")
    os.remove(claude / "-site" / "open-tool.jsonl")
    seen = local.chat(first["id"])["time"]
    assert local.chat(first["id"], seen)["same"]
    os.utime(path)
    assert local.chat(first["id"], seen)["turns"]
    # Unchanged chat files are listed from the mtime/size cache; a write or a new file is read again.
    listed = local.projects()
    local._heads = None
    assert local.projects() == listed
    local._heads = {}
    assert local.projects() == listed
    # Another process's temporary file is left alone, and a cache that can't be saved doesn't stop listing.
    monkeypatch.setattr(local, "HEADS", tmp_path / "cache" / "heads.json")
    (tmp_path / "cache" / "heads.new").mkdir(parents=True)
    local._heads = {}
    assert local.projects() == listed and local.HEADS.is_file()
    (tmp_path / "file").write_text("")
    monkeypatch.setattr(local, "HEADS", tmp_path / "file" / "heads.json")
    local._heads = {}
    assert local.projects() == listed
    edited_path = Path(next(c["id"] for c in site["chats"] if c["tool"] == "claude").split(":", 1)[1])
    edited_path.write_text(json.dumps({"type": "user", "cwd": str(tmp_path / "site"), "message": {"content": "fix the footer"}}) + "\n")
    edited = next(c for p in local.projects() for c in p["chats"] if c["id"] == f"claude:{edited_path}")
    assert edited["title"] == "fix the footer"
    (claude / "-site/new.jsonl").write_text(json.dumps(
        {"type": "user", "cwd": str(tmp_path / "site"), "message": {"content": "add a search box"}}) + "\n")
    assert "add a search box" in {c["title"] for p in local.projects() for c in p["chats"]}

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

    # Cache reads stay separate from fresh input, context is the last call, and streaming chunks count once.
    (claude / "-site/usage.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "user", "cwd": site["path"], "message": {"content": "count the tokens"}},
        {"type": "assistant", "message": {"id": "m1", "model": "claude-sonnet-4-5", "content": [{"type": "text", "text": "Working."}],
            "usage": {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 70, "output_tokens": 5}}},
        {"type": "assistant", "message": {"id": "m1", "model": "claude-sonnet-4-5", "content": [{"type": "tool_use", "id": "t1", "name": "Read", "input": {}}],
            "usage": {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 70, "output_tokens": 5}}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}},
        {"type": "assistant", "message": {"id": "m2", "model": "claude-sonnet-4-5", "content": [{"type": "text", "text": "Done."}],
            "usage": {"input_tokens": 8, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 101, "output_tokens": 3}}},
    ]) + "\n")
    tok = local.chat(f"claude:{claude}/-site/usage.jsonl")["turns"][0]["tokens"]
    assert (tok["input"], tok["cache_write"], tok["cache_read"], tok["output"]) == (18, 20, 171, 8)
    assert tok["context"] == 109 and tok["hit"] == 82 and tok["window"] == 200_000 and tok["model"] == "claude-sonnet-4-5"
    assert tok["by_model"]["claude-sonnet-4-5"]["cache_read"] == 171
    (codex / "2026/12/24/usage.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"type": "session_meta", "payload": {"cwd": site["path"], "model": "gpt-5.2-codex"}},
        {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"text": "count the tokens"}]}},
        {"type": "event_msg", "payload": {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4},
            "total_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4}, "model_context_window": 272000}}},
        {"type": "event_msg", "payload": {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4},
            "total_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4}, "model_context_window": 272000}}},
        {"type": "event_msg", "payload": {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 120, "cached_input_tokens": 110, "output_tokens": 6},
            "total_token_usage": {"input_tokens": 220, "cached_input_tokens": 190, "output_tokens": 10}, "model_context_window": 272000}}},
    ]) + "\n")
    tok = local.chat(f"codex:{codex}/2026/12/24/usage.jsonl")["turns"][0]["tokens"]
    assert (tok["input"], tok["cache_write"], tok["cache_read"], tok["output"]) == (30, 0, 190, 10)
    assert tok["context"] == 120 and tok["hit"] == 86 and tok["window"] == 272_000 and tok["model"] == "gpt-5.2-codex"
    done = next(e for e in chat._claude({"type": "result", "subtype": "success", "usage": {
        "input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 70, "output_tokens": 5},
        "modelUsage": {"claude-sonnet-4-5": {"inputTokens": 10, "cacheCreationInputTokens": 20, "cacheReadInputTokens": 70, "outputTokens": 5}}}, set())
        if e["t"] == "done")
    assert done["tokens"]["input"] == 10 and done["tokens"]["cache_read"] == 70 and done["tokens"]["hit"] == 70
    assert done["tokens"]["in"] == 100 and done["tokens"]["window"] == 200_000

    # Knowledge checks only synced projects that still exist outside temporary and thread folders.
    from knowledge_factory import config, hub

    from gyoza import knowledge

    monkeypatch.setenv("KF_PERSON", "reader")
    monkeypatch.setattr(config, "HOME", tmp_path)
    monkeypatch.setattr(local, "TEMP", (archive.resolve(),))
    monkeypatch.setattr(local, "COPIES", board)
    monkeypatch.setattr(knowledge, "CACHE", tmp_path / "metrics.json")
    monkeypatch.setattr(knowledge, "_setup", lambda: (config.Org(), hub.Store("test", object()), "reader", "me"))
    folders = [added, board, archive, tmp_path / "gone"]
    (tmp_path / "synced.json").write_text(json.dumps(list(map(str, folders))))
    calls = []

    def pull(self, version=None):
        calls.append(self.repo)
        if self.repo == "test-org":
            return hub.Snapshot("1", {"goals.md": "Live" if version else "New"})
        if self.repo == "test-memory-person-me":
            return hub.Snapshot("2", {"memory.json": '{"profile":{"preferences":["Short answers"]}}'})
        return hub.Snapshot(None, {})

    monkeypatch.setattr(hub.Knowledge, "pull", pull)
    (tmp_path / "learned.jsonl").write_text(json.dumps({"scope": "org", "item": "goals.md", "evidence": ["abc123"]}) + "\n")
    rows = knowledge.levels([])
    assert rows[0]["files"][0]["chats"] == ["abc123"]
    assert [r["scope"] for r in rows] == ["org", "person:me", "project:added"]
    assert rows[0]["files"][0]["status"] == "untested"
    assert len(calls) == 7
    calls.clear()
    assert knowledge.levels([]) == rows and not calls
    knowledge._changed("org")  # what was just shared shows at once, and only that level is asked for
    assert knowledge.levels([]) == rows and set(calls) == {"test-org", "test-memory-org"}
    calls.clear()

    # A stale view returns immediately. The worker checks memory-only levels, then rediscovers empty ones later.
    now = knowledge.time.time()
    monkeypatch.setattr(knowledge.time, "time", lambda: now + 90)
    with monkeypatch.context() as patch:
        workers = []
        patch.setattr(knowledge.subprocess, "Popen", lambda args, **kw: workers.append(args))
        assert knowledge.levels([]) == rows and len(workers) == 1 and not calls
    assert knowledge.levels([], _worker=True) == rows
    assert len(calls) == 5 and not any("project" in c for c in calls)
    calls.clear()
    monkeypatch.setattr(knowledge.time, "time", lambda: now + 7 * 3600)
    assert knowledge.levels([], _worker=True) == rows and len(calls) == 7
    added.rmdir()
    assert knowledge.levels([], _worker=True) == rows[:2]

    # Usage is counted by the command line too, so Settings > Usage works in a browser and on a phone.
    from gyoza import usage

    project_path = tmp_path / "site"
    stamp = "2026-01-02T03:04:05Z"
    compact = lambda d: json.dumps(d, separators=(",", ":"))  # noqa: E731
    (claude / "-site/usage.jsonl").write_text("\n".join(compact(d) for d in [
        {"type": "user", "cwd": str(project_path), "timestamp": stamp, "message": {"content": "count this"}},
        {"type": "assistant", "timestamp": stamp, "requestId": "r", "message": {"id": "m", "model": "claude-sonnet-5-6",
            "usage": {"input_tokens": 1000, "cache_read_input_tokens": 500, "output_tokens": 100}, "content": []}},
    ]) + "\n")
    (codex / "2026/12/24/usage.jsonl").write_text("\n".join(compact(d) for d in [
        {"type": "session_meta", "timestamp": stamp, "payload": {"cwd": str(project_path)}},
        {"type": "turn_context", "timestamp": stamp, "payload": {"model": "gpt-5.6-sol"}},
        {"type": "response_item", "timestamp": stamp, "payload": {"type": "message", "role": "user", "content": [{"text": "count codex"}]}},
        {"type": "event_msg", "timestamp": stamp, "payload": {"type": "token_count", "rate_limits": {"primary": {"window_minutes": 300, "used_percent": 42, "resets_at": 1767400000}},
            "info": {"last_token_usage": {"input_tokens": 2000, "cached_input_tokens": 500, "output_tokens": 200}, "total_token_usage": {"input_tokens": 2000}}}},
    ]) + "\n")
    monkeypatch.setattr(usage, "HOME", tmp_path)
    monkeypatch.setattr(usage, "TEMP", ())
    report = usage.report(0, 2_000_000_000, "", "")
    assert report["all"]["calls"] == 2 and report["all"]["total"] == 3800
    assert [g["tool"] for g in report["agents"]] == ["claude", "codex"]
    assert str(project_path) in report["projects"]
    assert report["limits"][0]["tool"] == "codex" and report["limits"][0]["used"] == 42
    assert web.allowed(["view", "usage", "0", "2000000000", "", ""])
    assert "usage_report" in web.SHIM and '["view", "usage"' in web.SHIM
    capsys.readouterr()
    assert cli.main(["view", "usage", "0", "2000000000", "", ""]) == 0
    assert json.loads(capsys.readouterr().out) == report
