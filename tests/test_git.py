import io
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from knowledge_factory import importer

from gyoza import accounts, chat, cli, git, tickets


def test_ticket_thread_copy_rewind_undo_commit_merge(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a, cwd=repo: subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True)  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "t")
    (repo / "a.txt").write_text("one\n")
    run("add", ".")
    run("commit", "-qm", "init")
    run("checkout", "-qb", "work")
    run("commit", "-qm", "Earlier work", "--allow-empty")

    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    t = tickets.add(str(repo), "Fix the title")
    copy = tickets.begin(t["id"])
    w = tmp_path / "copies" / "app" / "app-1-fix-the-title"
    assert t["id"] == "APP-1" and copy["copy"] == str(w) and copy["branch"] == "gyoza/app-1-fix-the-title" and copy["status"] == "doing"

    snap = git.checkpoint(str(w))["id"]
    (w / "a.txt").write_text("bad\n")
    (w / "stray.txt").write_text("x\n")
    git.rewind(str(w), snap)
    assert (w / "a.txt").read_text() == "one\n" and not (w / "stray.txt").exists()

    (w / "a.txt").write_text("two\n")
    (w / "junk.txt").write_text("x\n")
    git.undo(str(w), "junk.txt")
    assert not (w / "junk.txt").exists()

    monkeypatch.setenv("GYOZA_EDITOR", "true")
    assert cli.main(["open", str(w), "a.txt", "2"]) == 0
    with pytest.raises(SystemExit, match="outside the folder"):
        cli.main(["open", str(w), str(repo / "a.txt")])

    # Committed work shows since the branch the copy was made from, beside files that are not committed.
    git.commit(str(w), "Change a")
    (w / "new file.txt").write_text("x\n")
    seen = chat.changes(str(w))
    assert seen["branch"] == copy["branch"] and seen["base"] == "work" and [c["title"] for c in seen["commits"]] == ["Change a"]
    assert {f["path"]: f["committed"] for f in seen["files"]} == {"a.txt": True, "new file.txt": False}
    assert "+two" in seen["diff"] and "new file.txt" in seen["diff"]
    git.undo(str(w), "new file.txt")

    (repo / "a.txt").write_text("three\n")
    run("commit", "-qam", "Change a too")
    capsys.readouterr()
    assert cli.main(["git", "merge", str(w)]) == 0  # both changed the same line: nothing moves in the project
    assert json.loads(capsys.readouterr().out)["conflicts"] == ["a.txt"]
    assert (repo / "a.txt").read_text() == "three\n" and not (repo / ".git" / "MERGE_HEAD").exists()
    assert w.exists() and tickets.all_tickets()[0]["status"] == "doing"

    assert git.update(str(w)) == {"from": "work", "conflicts": ["a.txt"]}
    assert chat.changes(str(w))["conflicts"] == ["a.txt"]
    with pytest.raises(SystemExit, match="Still in conflict: a.txt"):
        git.commit(str(w), "Too early")
    (w / "a.txt").write_text("two and three\n")
    head = git.commit(str(w), "Resolve a")["commit"]
    assert cli.main(["git", "merge", str(w)]) == 0
    assert git._git(repo, "rev-parse", "--short", "HEAD") == head  # a plain fast-forward
    assert tickets.all_tickets()[0]["status"] == "done"
    assert (repo / "a.txt").read_text() == "two and three\n" and not w.exists()

    # Runs started at the same moment all keep their ticket, and the file stays valid.
    env = {**os.environ, "HOME": str(tmp_path / "home"), "PYTHONPATH": str(Path(tickets.__file__).parents[1])}
    adding = "import sys; from gyoza import tickets; tickets.add(sys.argv[1], 'Parallel')"
    procs = [subprocess.Popen([sys.executable, "-c", adding, str(repo)], env=env) for _ in range(20)]
    assert [p.wait() for p in procs] == [0] * 20
    saved = json.loads((tmp_path / "home" / ".gyoza" / "tickets.json").read_text())
    assert {t["id"] for t in saved["items"]} == {f"APP-{n}" for n in range(1, 21)}


def test_a_ticket_moves_to_the_other_agent_when_a_plan_hits_its_limit(tmp_path, monkeypatch):
    repo, bins = tmp_path / "app", tmp_path / "bin"
    repo.mkdir()
    bins.mkdir()
    for args in (["init", "-qb", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    monkeypatch.setattr(chat, "LIMITS", tmp_path / "limits.json")
    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})

    def agent(tool, *events, work="true", code=0):
        """A stand-in CLI that keeps the message it was given, does some work and prints these events."""
        lines = "\n".join(json.dumps(e) for e in events)
        first, rest = lines.partition("\n")[::2]  # the session id comes first, then the work
        (bins / tool).write_text(f"#!/bin/sh\nprintf '%s\\n' \"$@\" > '{tmp_path}/{tool}.args'\ncat <<'END'\n{first}\nEND\n{work}\ncat <<'END'\n{rest}\nEND\nexit {code}\n")
        (bins / tool).chmod(0o755)

    def run(tool, say=""):
        out = io.StringIO()
        tickets.run("APP-1", tool, out=out, say=say)
        t = tickets.all_tickets()[0]
        return [json.loads(x) for x in out.getvalue().splitlines()], t, (tmp_path / f"{tool}.args").read_text()

    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    claude_file = tmp_path / "claude" / "app" / "cl.jsonl"
    codex_file = tmp_path / "codex" / "2026" / "01" / "01" / "rollout-cx.jsonl"

    def chat_file(path, context, at):
        """The session as its tool saves it: one reply, with the session's size and time."""
        path.parent.mkdir(parents=True, exist_ok=True)
        rows = [{"type": "user", "message": {"content": "go"}}, {"type": "assistant", "timestamp": at, "message": {
            "content": [{"type": "text", "text": "Title is half done"}], "usage": {"input_tokens": context}}}]
        path.write_text("\n".join(json.dumps(r) for r in rows))

    chat_file(claude_file, 1000, "2000-01-01T00:00:00Z")
    chat_file(codex_file, 1000, "2000-01-01T00:00:00Z")
    tickets.add(str(repo), "Fix the title")
    spent = "You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 4:05 AM."
    stopped = [{"type": "thread.started", "thread_id": "cx"}, {"type": "error", "message": spent},
               {"type": "turn.failed", "error": {"message": spent}}]
    agent("codex", *stopped, code=1)
    events, t, asked = run("codex")
    assert "-m\n" not in asked  # Codex keeps its own default
    assert [e["t"] for e in events] == ["session", "limit", "done"] and events[1]["text"].endswith("4:05 AM")
    assert t["status"] == "todo" and t["note"].startswith("Codex: limit reached, resets ")  # no work yet
    assert chat.limits()["codex"]["text"] == t["note"]

    agent("codex", *stopped, code=1, work="echo x > title.txt")
    assert run("codex")[1]["status"] == "review"

    agent("claude", {"type": "system", "subtype": "init", "session_id": "cl"}, {"type": "result", "subtype": "success"})
    _, t, asked = run("claude", "Use blue")
    assert t["status"] == "review" and t["note"] == "" and t["agent"] == "claude"
    assert {a: x["session"] for a, x in t["threads"].items()} == {"codex": "cx", "claude": "cl"}
    assert "Fix the title" in asked and "Codex already worked" in asked and "title.txt" in asked and "Use blue" in asked
    assert "--resume" not in asked and "--model\nsonnet\n" in asked  # the cheap model unless the ticket says
    tickets.update("APP-1", model="opus")

    agent("codex", {"type": "thread.started", "thread_id": "cx"}, {"type": "turn.completed"})
    _, t, asked = run("codex", "Your turn")
    assert "resume\ncx\n" in asked and "Claude already worked" in asked and chat.limits() == {}
    assert "-m\n" not in asked  # a Claude model is not passed to Codex

    soon = int(time.time()) + 3600
    text = "You've hit your 5-hour limit \u00b7 resets 5:30am (Asia/Calcutta)"
    agent("claude", {"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": soon}},
          {"type": "assistant", "error": "rate_limit", "message": {"content": [{"type": "text", "text": text}]}},
          {"type": "result", "subtype": "success", "is_error": True, "result": text}, code=1)
    events, t, asked = run("claude")
    assert [e["t"] for e in events] == ["limit", "done"] and events[0]["resets"] == soon
    assert "--model\nopus\n" in asked
    assert "--resume\ncl\n" in asked and t["status"] == "review" and t["note"] == chat.limits()["claude"]["text"]
    assert t["runs"][-1]["limit"] and t["runs"][-1]["failed"]  # the usage page counts these

    # An expired session that has grown large costs more to resume than a new thread with a summary.
    chat_file(claude_file, 200_000, "2000-01-01T00:00:00Z")
    seen = tmp_path / "seen.json"
    agent("claude", {"type": "system", "subtype": "init", "session_id": "new"},
          {"type": "result", "subtype": "success", "usage": {"cache_creation_input_tokens": 7, "output_tokens": 2}},
          work=f"sleep 1; cp '{tickets.FILE}' '{seen}'")
    _, t, asked = run("claude")
    assert "--strict-mcp-config" in asked  # a new ticket thread starts without outside connectors
    assert "--resume" not in asked and "Fix the title" in asked and "An earlier run" not in asked and "Title is half done" in asked
    assert json.loads(seen.read_text())["items"][0]["session"] == "new"  # kept while the run is still going
    assert t["runs"][-1] | {"at": 0, "ms": 0} == {"at": 0, "ms": 0, "agent": "claude", "resumed": False, "failed": False, "limit": False, "in": 7, "cache_write": 7, "cached": 0, "out": 2}

    # A thread started without the person's rules and connectors says so, and a resume starts the same way.
    agent("claude", {"type": "system", "subtype": "init", "session_id": "lean"},
          {"type": "assistant", "message": {"content": [], "usage": {"input_tokens": 9}}}, {"type": "result", "subtype": "success"})
    for resume, asked_for, start in (("", ["rules", "connectors"], 9), ("lean", [], 0)):
        out = io.StringIO()
        chat.send("claude", str(repo), "go", resume, out=out, without=asked_for)
        done = json.loads(out.getvalue().splitlines()[-1])
        asked = (tmp_path / "claude.args").read_text()
        assert done["without"] == ["rules", "connectors"] and done["start"] == start
        assert "claudeMdExcludes" in asked and "--strict-mcp-config" in asked


def test_a_message_moves_to_the_next_account_when_one_hits_its_limit(tmp_path, monkeypatch):
    bins = tmp_path / "bin"
    bins.mkdir()
    monkeypatch.setattr(chat, "LIMITS", tmp_path / "limits.json")
    monkeypatch.setattr(accounts, "ROOT", tmp_path / "accounts")
    monkeypatch.setattr(accounts, "THREADS", tmp_path / "threads.json")
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})
    (accounts.ROOT / "claude" / "work").mkdir(parents=True)

    def claude(main_says, other_says="ok"):
        """A stand-in CLI that answers by the account folder it was run with, and logs each call."""
        def lines(say):
            start = {"type": "system", "subtype": "init", "session_id": "s1"}
            if say == "lost":
                return "echo 'No conversation found' >&2; exit 1"
            text = "You've hit your 5-hour limit" if say == "limit" else "done"
            reply = {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}} | ({"error": "rate_limit"} if say == "limit" else {})
            end = {"type": "result", "subtype": "success", "is_error": say == "limit"}
            return "cat <<'END'\n" + "\n".join(json.dumps(e) for e in (start, reply, end)) + "\nEND"

        resumed = f'case "$*" in *--resume*)\n{lines(other_says)}\n;;\n*)\n{lines("ok")}\n;;\nesac'
        (bins / "claude").write_text(f"#!/bin/sh\necho \"${{CLAUDE_CONFIG_DIR:-main}} $*\" >> '{tmp_path}/calls'\n"
                                     f"if [ -z \"$CLAUDE_CONFIG_DIR\" ]; then\n{lines(main_says)}\nelse\n{resumed}\nfi\n")
        (bins / "claude").chmod(0o755)

    def send(resume=""):
        out, calls = io.StringIO(), tmp_path / "calls"
        calls.write_text("")
        chat.send("claude", str(tmp_path), "Fix it", resume, out=out)
        return [json.loads(x) for x in out.getvalue().splitlines()], calls.read_text()

    claude("limit")
    events, calls = send()
    assert [e["t"] for e in events] == ["account", "session", "account", "session", "text", "done"]
    assert events[2]["name"] == "work" and events[-1]["ok"] and events[-1]["account"] == "work"
    assert calls.splitlines()[1].startswith(str(accounts.ROOT / "claude" / "work")) and "--resume s1" in calls
    assert (accounts.ROOT / "claude" / "work" / "projects").is_symlink()
    assert chat.limit_of("claude", "main") and chat.limits() == {}  # one account is still free
    assert accounts.of_thread("claude", "s1") == "work"

    # A thread that another account cannot continue starts again there with a summary.
    chat.set_limit("claude", "main", 0)
    accounts.keep_thread("claude", "s1", "main")
    claude("limit", other_says="lost")
    events, calls = send("s1")
    assert events[-1]["ok"] and "carries on an earlier thread" in calls and not [e for e in events if e["t"] == "error"]

    # A thread started without connectors is not handed the main account's.
    monkeypatch.setattr(accounts, "connector_args", lambda tool, name: ["--main-connectors"])
    monkeypatch.setattr(chat, "SKIPPED", tmp_path / "skipped.json")
    monkeypatch.setattr(chat, "OWN_MCP", tmp_path / "own-mcp.json")
    claude("ok")
    for without, handed in (([], True), (["connectors"], False)):
        calls = tmp_path / "calls"
        calls.write_text("")
        chat.send("claude", str(tmp_path), "go", out=io.StringIO(), without=without)
        assert ("--main-connectors" in calls.read_text()) is handed
