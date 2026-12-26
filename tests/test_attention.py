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
    tool = lambda name: {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t", "name": name, "input": {}}]}}  # noqa: E731
    result = {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]}}
    stopped = {"type": "user", "message": {"content": [{"type": "text", "text": "[Request interrupted by user]"}]}}
    for want, age, records in [
        ("live", 120, [ask, say("Reading it."), tool("Read"), result]),
        ("failed", 120, [ask, tool("Read"), result, stopped]),
        ("live", 120, [ask]),
        ("failed", 7200, [ask]),
        ("live", 120, [ask, say("Running the build."), tool("Bash")]),
        ("live", 120, [ask, tool("Bash")]),
        ("failed", 7200, [ask, tool("Bash")]),
        ("waiting", 60, [{**ask, "permissionMode": "plan"}, tool("ExitPlanMode")]),
        ("failed", 60, [ask, {**say("API Error: overloaded"), "error": "server_error"}]),
        ("waiting", 60, [ask, {**say("You've hit your session limit"), "error": "rate_limit"}]),
        ("done", 60, [ask, say("Done."), ended]),
        ("failed", 60, [ask, {"type": "result", "subtype": "error", "is_error": True}]),
        ("waiting", 60, [ask, say("The top one or the side one?"), ended]),
        ("waiting", 60, [ask, question]),
        ("waiting", 60, [{**ask, "permissionMode": "plan"}, say("Here is the plan."), ended]),
        ("live", 1, [ask]),
    ]:
        path = _write(folder / "chat.jsonl", *records, age=age)
        assert local.state(path, "claude", path.stat().st_mtime) == want
    call = {"type": "response_item", "payload": {"type": "function_call", "call_id": "1", "name": "shell", "arguments": "{}"}}
    running = _write(tmp_path / "running.jsonl", call, age=120)
    assert local.state(running, "codex", running.stat().st_mtime) == "live"
    output = {"type": "response_item", "payload": {"type": "function_call_output", "call_id": "1", "output": "ok"}}
    aborted = {"type": "event_msg", "payload": {"type": "turn_aborted"}}
    for want, records in [("live", [call, output]), ("done", [call, output, aborted])]:
        running = _write(tmp_path / "running.jsonl", *records, age=120)
        assert local.state(running, "codex", running.stat().st_mtime) == want
    codex = _write(tmp_path / "codex.jsonl", {"type": "event_msg", "payload": {"type": "task_complete", "error": {"message": "limit reached"}}})
    assert local.state(codex, "codex", codex.stat().st_mtime) == "failed"
