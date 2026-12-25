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


def test_a_finished_turn_is_done(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    path = _write(folder / "done.jsonl",
                  {"type": "user", "cwd": str(site), "message": {"content": "fix the header"}},
                  {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done."}]}},
                  {"type": "result", "subtype": "success", "is_error": False})
    assert local.state(path, "claude", path.stat().st_mtime) == "done"


def test_a_failed_turn_is_failed(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    path = _write(folder / "fail.jsonl",
                  {"type": "user", "cwd": str(site), "message": {"content": "fix the header"}},
                  {"type": "result", "subtype": "error", "is_error": True})
    assert local.state(path, "claude", path.stat().st_mtime) == "failed"


def test_a_question_is_waiting(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    path = _write(folder / "ask.jsonl",
                  {"type": "user", "cwd": str(site), "message": {"content": "which header?"}},
                  {"type": "assistant", "message": {"content": [{"type": "text", "text": "The top one or the side one?"}]}},
                  {"type": "result", "subtype": "success", "is_error": False})
    assert local.state(path, "claude", path.stat().st_mtime) == "waiting"


def test_an_unanswered_ask_is_waiting(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    path = _write(folder / "tool.jsonl",
                  {"type": "user", "cwd": str(site), "message": {"content": "pick a colour"}},
                  {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "q1", "name": "AskUserQuestion", "input": {}}]}})
    assert local.state(path, "claude", path.stat().st_mtime) == "waiting"


def test_a_fresh_unfinished_chat_is_live(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    path = _write(folder / "live.jsonl",
                  {"type": "user", "cwd": str(site), "message": {"content": "keep going"}},
                  age=1)
    assert local.state(path, "claude", path.stat().st_mtime) == "live"
    assert [c["id"] for c in local.live()] == [f"claude:{path}"]


def test_a_plan_that_finished_is_waiting(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    path = _write(folder / "plan.jsonl",
                  {"type": "user", "cwd": str(site), "permissionMode": "plan", "message": {"content": "plan the change"}},
                  {"type": "assistant", "message": {"content": [{"type": "text", "text": "Here is the plan."}]}},
                  {"type": "result", "subtype": "success", "is_error": False})
    assert local.state(path, "claude", path.stat().st_mtime) == "waiting"


def test_codex_failure_and_question(monkeypatch, tmp_path):
    folder, site = _home(monkeypatch, tmp_path)
    (tmp_path / "codex/2026/12/24").mkdir(parents=True)
    failed = _write(tmp_path / "codex/2026/12/24/fail.jsonl",
                    {"type": "session_meta", "payload": {"cwd": str(site)}},
                    {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"text": "run it"}]}},
                    {"type": "event_msg", "payload": {"type": "task_complete", "error": {"message": "limit reached"}}})
    asked = _write(tmp_path / "codex/2026/12/24/ask.jsonl",
                   {"type": "session_meta", "payload": {"cwd": str(site)}},
                   {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"text": "which file?"}]}},
                   {"type": "response_item", "payload": {"type": "message", "role": "assistant", "content": [{"text": "The README or the license?"}]}},
                   {"type": "event_msg", "payload": {"type": "task_complete"}})
    assert local.state(failed, "codex", failed.stat().st_mtime) == "failed"
    assert local.state(asked, "codex", asked.stat().st_mtime) == "waiting"
