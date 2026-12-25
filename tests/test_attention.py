"""A thread's list state is live, finished, failed, or waiting for an answer."""

import json
import os
import time

from knowledge_factory import importer

from gyoza import local, tickets


def _home(monkeypatch, tmp_path):
    claude = tmp_path / "claude"
    (claude / "-site").mkdir(parents=True)
    (tmp_path / "site").mkdir()
    monkeypatch.setattr(local, "TEMP", ())
    monkeypatch.setattr(importer, "ROOT", claude)
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    monkeypatch.setattr(local, "ADDED", tmp_path / ".gyoza" / "projects.jsonl")
    monkeypatch.setattr(tickets, "FILE", tmp_path / ".gyoza" / "tickets.json")
    return claude / "-site", tmp_path / "site"


def _write(path, *records, age=60):
    path.write_text("".join(json.dumps(r) + "\n" for r in records))
    os.utime(path, (time.time() - age,) * 2)
    return path


def test_a_thread_is_finished_failed_waiting_or_live(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    ask = {"type": "user", "cwd": str(site), "message": {"content": "fix the header"}}
    say = lambda text: {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}  # noqa: E731
    ended = {"type": "result", "subtype": "success", "is_error": False}
    question = {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {}}]}}
    for want, age, records in [
        ("done", 60, [ask, say("Done."), ended]),
        ("failed", 60, [ask, {"type": "result", "subtype": "error", "is_error": True}]),
        ("waiting", 60, [ask, say("The top one or the side one?"), ended]),
        ("waiting", 60, [ask, question]),
        ("waiting", 60, [{**ask, "permissionMode": "plan"}, say("Here is the plan."), ended]),
        ("live", 1, [ask]),
    ]:
        path = _write(folder / "chat.jsonl", *records, age=age)
        assert local.state(path, "claude", path.stat().st_mtime) == want
    codex = _write(tmp_path / "codex.jsonl", {"type": "event_msg", "payload": {"type": "task_complete", "error": {"message": "limit reached"}}})
    assert local.state(codex, "codex", codex.stat().st_mtime) == "failed"
