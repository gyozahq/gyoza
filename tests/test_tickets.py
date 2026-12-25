import io
import json
import os
import subprocess
from pathlib import Path

from knowledge_factory import importer

from gyoza import chat, git, tickets


def _repo(tmp_path, monkeypatch):
    repo = tmp_path / "app"
    repo.mkdir()
    for args in (["init", "-qb", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    return repo


def _claude_file(session, text="ok"):
    path = importer.ROOT / "app" / f"{session}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    rows = [{"type": "user", "message": {"content": "go"}},
            {"type": "assistant", "timestamp": "2099-01-01T00:00:00Z",
             "message": {"content": [{"type": "text", "text": text}], "usage": {"input_tokens": 10}}}]
    path.write_text("\n".join(json.dumps(r) for r in rows))
    return f"claude:{path}"


def test_old_single_thread_records_still_list_and_resume(tmp_path, monkeypatch):
    repo = _repo(tmp_path, monkeypatch)
    chat_id = _claude_file("old")
    tickets.FILE.write_text(json.dumps({"counts": {"APP": 1}, "items": [{
        "id": "APP-1", "title": "Fix", "body": "", "project": str(repo), "status": "review", "agent": "claude",
        "copy": str(repo), "branch": "main", "chat": chat_id, "session": "old", "note": "", "model": "",
        "created": 1, "updated": 1, "threads": {"claude": {"session": "old", "chat": chat_id}},
    }]}))
    t = tickets.all_tickets()[0]
    assert tickets.history(t) == [{"agent": "claude", "session": "old", "chat": chat_id}]
    assert tickets._threads(t)["claude"]["session"] == "old"


def test_a_ticket_keeps_each_thread_with_the_same_agent(tmp_path, monkeypatch):
    repo = _repo(tmp_path, monkeypatch)
    t = tickets.add(str(repo), "Fix")
    tickets.begin(t["id"])
    copy = tickets.all_tickets()[0]["copy"]
    first, second = _claude_file("one"), _claude_file("two")
    tickets.note(copy, "claude", "one")
    tickets.note(copy, "claude", "two")
    kept = tickets.all_tickets()[0]
    assert [x["session"] for x in tickets.history(kept)] == ["one", "two"]
    assert kept["threads"]["claude"] == {"session": "two", "chat": second}
    assert kept["session"] == "two" and first != second


def test_history_lists_threads_from_every_agent(tmp_path, monkeypatch):
    repo = _repo(tmp_path, monkeypatch)
    t = tickets.add(str(repo), "Fix")
    tickets.begin(t["id"])
    copy = tickets.all_tickets()[0]["copy"]
    tickets.note(copy, "codex", "cx")
    tickets.note(copy, "claude", "cl")
    tickets.note(copy, "claude", "cl2")
    listed = tickets.history(tickets.all_tickets()[0])
    assert [(x["agent"], x["session"]) for x in listed] == [("codex", "cx"), ("claude", "cl"), ("claude", "cl2")]


def test_resume_uses_the_newest_thread_for_that_agent(tmp_path, monkeypatch):
    repo = _repo(tmp_path, monkeypatch)
    bins = tmp_path / "bin"
    bins.mkdir()
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})
    (bins / "claude").write_text(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > '" + str(tmp_path / "claude.args") + "'\n"
        "echo '{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"two\"}'\n"
        "echo '{\"type\":\"result\",\"subtype\":\"success\"}'\n")
    (bins / "claude").chmod(0o755)
    t = tickets.add(str(repo), "Fix")
    begun = tickets.begin(t["id"])
    tickets.FILE.write_text(json.dumps({"counts": {"APP": 1}, "items": [{
        **{k: begun[k] for k in begun if k != "prompt"},
        "agent": "claude", "status": "review", "session": "two", "chat": _claude_file("two"),
        "threads": {"claude": {"session": "two", "chat": _claude_file("two")}},
        "history": [
            {"agent": "claude", "session": "one", "chat": _claude_file("one")},
            {"agent": "claude", "session": "two", "chat": _claude_file("two")},
        ],
    }]}))
    tickets.run("APP-1", "claude", out=io.StringIO())
    asked = (tmp_path / "claude.args").read_text()
    assert "--resume\ntwo\n" in asked and "--resume\none\n" not in asked
    assert [x["session"] for x in tickets.history(tickets.all_tickets()[0])] == ["one", "two"]
    assert len(tickets.all_tickets()[0]["runs"]) == 1
