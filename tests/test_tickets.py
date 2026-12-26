import asyncio
import io
import json
import os
import subprocess
from pathlib import Path

import pytest
from knowledge_factory import importer

from gyoza import ask, chat, cli, git, tickets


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


def test_two_people_share_one_list_of_tickets_and_lose_nothing(tmp_path, monkeypatch):
    from gyoza import shared

    hub = tmp_path / "hub.git"
    subprocess.run(["git", "init", "-q", "--bare", str(hub)], check=True)
    repos = {}
    for name in ("Ana", "Bo"):
        repo = repos[name] = tmp_path / name / "app"
        repo.mkdir(parents=True)
        for args in (["init", "-qb", "main"], ["config", "user.name", name], ["config", "user.email", "t@t"], ["remote", "add", "origin", str(hub)]):
            subprocess.run(["git", *args], cwd=repo, check=True)

    def on(name, do, *args, **kw):
        monkeypatch.setattr(tickets, "FILE", tmp_path / name / "tickets.json")
        return do(*args, **kw)

    def by_title(name):
        return {t["title"]: t for t in on(name, tickets.all_tickets)}

    first = on("Ana", tickets.add, str(repos["Ana"]), "Login", "It breaks.")
    on("Ana", tickets.update, first["id"], note="private", chat="claude:/secret")
    on("Bo", tickets.add, str(repos["Bo"]), "Search")  # the same number, before they shared
    on("Ana", shared.share, str(repos["Ana"]), True)
    on("Bo", shared.share, str(repos["Bo"]), True)
    on("Ana", shared.sync, str(repos["Ana"]))
    assert {t: x["id"] for t, x in by_title("Ana").items()} == {t: x["id"] for t, x in by_title("Bo").items()} == {"Login": "APP-1", "Search": "APP-2"}
    login = by_title("Bo")["Login"]
    assert login["from"] == "Ana" and login["project"] == str(repos["Bo"]) and not login["note"] and not login["chat"]

    # Both change one ticket before either syncs.
    on("Ana", tickets.update, "APP-1", who="Bo", body="It breaks on Safari.")
    on("Bo", tickets.update, "APP-1", status="review", body="It breaks at night.")
    for name in ("Ana", "Bo", "Ana"):
        on(name, shared.sync, str(repos[name]))
    a, b = by_title("Ana")["Login"], by_title("Bo")["Login"]
    assert a["who"] == b["who"] == "Bo" and a["status"] == b["status"] == "review"
    assert a["body"] == b["body"] and "Safari" in a["body"] and "night" in a["body"]
    assert by_title("Ana")["Login"]["note"] == "private"

    # A running ticket stays; a deleted one leaves both lists and does not come back.
    on("Ana", tickets.update, "APP-1", status="doing")
    with pytest.raises(SystemExit, match="Stop it first"):
        on("Ana", tickets.delete, "APP-1")
    on("Ana", tickets.update, "APP-1", status="todo")
    assert on("Ana", cli.main, ["tickets", "delete", "APP-1"]) == 0  # the command the app runs
    for name in ("Ana", "Bo", "Ana", "Bo"):
        on(name, shared.sync, str(repos[name]))
    assert list(by_title("Ana")) == list(by_title("Bo")) == ["Search"]

    # The chat says it deleted even when the sync after it fails.
    hub.rename(tmp_path / "offline.git")
    said = on("Ana", lambda: asyncio.run(ask.server().call_tool("delete_ticket", {"id": "APP-2"})))
    assert "Deleted APP-2" in str(said) and "after the next sync" in str(said)
