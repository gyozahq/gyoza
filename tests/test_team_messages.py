"""Teammate agent messages through the team's private repo: off by default, opt-in on both sides,
imported without auto-running local agents, correlated replies, offline delivery and idempotent replay."""

import json
import os
import subprocess
import sys
from pathlib import Path

SEND = """
import json, sys
from gyoza import team
reply_to = sys.argv[4] if len(sys.argv) > 4 else ""
print(json.dumps({"said": team.send(sys.argv[1], sys.argv[2], sys.argv[3], reply_to=reply_to)}))
"""

STUB = """#!/bin/sh
printf '%s %s\\n' "$(basename "$0")" "$*" >> "{log}"
exit 1
"""


def bare(path: Path) -> Path:
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(path)], check=True)
    return path


class Person:
    """One isolated computer: its own HOME, its own team repo clone and fake claude/codex on PATH."""

    def __init__(self, name: str, tmp_path: Path, log: Path):
        self.name = name
        self.home = tmp_path / name
        (self.home / ".knowledge-factory").mkdir(parents=True)
        (self.home / ".knowledge-factory" / "kf.toml").write_text(
            f'hub_prefix = "company"\n[env]\nKF_PERSON = "{name}"\nKF_STORE = "local"\nKF_UNTESTED = "1"\n')
        self.bin = tmp_path / f"{name}-bin"
        self.bin.mkdir()
        for tool in ("claude", "codex"):
            exe = self.bin / tool
            exe.write_text(STUB.format(log=log))
            exe.chmod(0o755)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("KF_", "GYOZA", "LANGSMITH"))}
        self.env |= {"HOME": str(self.home), "PYTHONPATH": os.pathsep.join(p for p in sys.path if p),
                     "PATH": f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}", "SHELL": "/usr/bin/true"}

    def run(self, *args: str, expect: int | None = 0):
        done = subprocess.run([sys.executable, "-m", "gyoza.cli", *args], env=self.env, cwd=self.home,
                              capture_output=True, text=True)
        if expect is not None:
            assert done.returncode == expect, f"{args}: {done.stderr[-1500:]}"
        return done

    def cli(self, *args: str):
        done = self.run(*args)
        return json.loads(done.stdout) if done.stdout[:1] in "[{" else done.stdout

    def send(self, sender: str, to: str, text: str, reply_to: str = "", expect: int | None = 0):
        done = subprocess.run([sys.executable, "-c", SEND, sender, to, text, *([reply_to] if reply_to else [])],
                              env=self.env, cwd=self.home, capture_output=True, text=True)
        if expect is not None:
            assert done.returncode == expect, done.stderr[-1500:]
        return json.loads(done.stdout)["said"] if done.returncode == 0 and done.stdout.strip() else done.stderr

    def messages(self) -> list[dict]:
        return self.cli("team", "messages")

    def sync(self, expect: int | None = 0):
        return self.run("workspace", "sync", expect=expect)

    def connect(self, repo: Path):
        self.cli("workspace", "me", self.name)
        self.cli("workspace", "connect", str(repo))

    def opt_in(self):
        self.cli("workspace", "messages", "on")


def git(repo: Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(repo), "-c", "user.name=test", "-c", "user.email=test@example.com", *args],
                          capture_output=True, text=True, check=True)
    return done.stdout


def repo_history(repo: Path) -> str:
    return git(repo, "log", "-p", "--all")


def test_teammate_messages_are_off_by_default(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)

    ana.send("ana/claude", "bo/claude", "Off the record?", expect=None)
    ana.sync()
    bo.sync()

    assert all("Off the record?" not in m["text"] for m in bo.messages())
    assert all(not m.get("remote") for m in ana.messages())
    assert "Off the record?" not in repo_history(repo)
    assert not log.exists()  # no claude or codex was started


def test_an_addressed_question_reaches_a_teammate_without_private_chats_or_auto_runs(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)
    ana.opt_in()
    bo.opt_in()

    chat = ana.home / ".claude" / "projects" / "-shop" / "secret.jsonl"
    chat.parent.mkdir(parents=True)
    chat.write_text(json.dumps({"type": "user", "cwd": str(ana.home),
                                "message": {"content": "My salary question, very private"}}) + "\n")
    ana.send("ana/claude", "bo/claude", "Which branch is green?")
    ana.sync()
    bo.sync()

    rows = bo.messages()
    ask = next(r for r in rows if r["text"] == "Which branch is green?")
    assert ask["from"] == "ana/claude" and ask["to"] == "bo/claude"
    assert ask["remote"] is True and ask["visibility"] == "team repo"
    assert ask["status"] != "replied"
    history = repo_history(repo)
    assert "Which branch is green?" in history
    assert "salary" not in history and "very private" not in history
    assert not log.exists()  # importing an ask starts no local claude or codex


def test_an_offline_reply_correlates_with_the_question_after_reconnect(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)
    ana.opt_in()
    bo.opt_in()

    ana.send("ana/claude", "bo/claude", "Is main green?")
    ana.sync()
    bo.sync()
    ask = next(r for r in bo.messages() if r["text"] == "Is main green?")

    # Bo answers while Ana is offline, and syncs before Ana reaches the repo again.
    bo.send("bo/claude", "ana/claude", "Main is green.", reply_to=ask["id"])
    assert any(r.get("reply_to") == ask["id"] and r["text"] == "Main is green." for r in bo.messages())
    bo.sync()
    assert next(r for r in bo.messages() if r["id"] == ask["id"])["status"] == "replied"

    ana.sync()
    rows = ana.messages()
    question = next(r for r in rows if r["id"] == ask["id"])
    replies = [r for r in rows if r.get("reply_to") == ask["id"]]
    assert question["status"] == "replied"
    assert len(replies) == 1
    assert replies[0]["from"] == "bo/claude" and replies[0]["to"] == "ana/claude"
    assert replies[0]["text"] == "Main is green."
    assert replies[0]["remote"] is True
    assert not log.exists()


def test_replaying_and_resyncing_messages_is_idempotent(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)
    ana.opt_in()
    bo.opt_in()

    ana.send("ana/claude", "bo/claude", "Status?")
    ana.sync()
    bo.sync()
    ask = next(r for r in bo.messages() if r["text"] == "Status?")
    bo.send("bo/claude", "ana/claude", "Done.", reply_to=ask["id"])
    bo.sync()
    ana.sync()

    before = {"ana": ana.messages(), "bo": bo.messages()}
    for _ in range(2):
        ana.sync()
        bo.sync()
    assert ana.messages() == before["ana"] and bo.messages() == before["bo"]

    # A replay delivers the same message id under another file name; it must not duplicate the row or reply.
    clone = tmp_path / "replay"
    subprocess.run(["git", "clone", "-q", str(repo), str(clone)], check=True)
    files = sorted((clone / "messages").glob("*.json"))
    assert files, "expected message files in the shared repo"
    payload = json.loads(files[0].read_text())
    (clone / "messages" / f"replay-{payload['id']}.json").write_text(json.dumps(payload))
    git(clone, "add", "-A")
    git(clone, "commit", "-qm", "replay")
    git(clone, "push", "-q", "origin", "main")

    ana.sync()
    bo.sync()
    for person in (ana, bo):
        rows = person.messages()
        assert sum(1 for r in rows if r["id"] == payload["id"]) == 1
        assert sum(1 for r in rows if r.get("reply_to") == payload["id"]) <= 1
        assert len(rows) == len(before[person.name])
    assert not log.exists()


def test_a_message_sent_while_the_repo_is_unreachable_delivers_once_when_back(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)
    ana.opt_in()
    bo.opt_in()

    offline = tmp_path / "team-offline.git"
    repo.rename(offline)
    ana.send("ana/claude", "bo/claude", "Queued while offline")
    assert any(r["text"] == "Queued while offline" for r in ana.messages())
    ana.sync(expect=None)  # may fail while the repo cannot be reached
    offline.rename(repo)
    ana.sync()
    bo.sync()
    bo.sync()

    rows = bo.messages()
    assert sum(1 for r in rows if r["text"] == "Queued while offline") == 1
    assert not log.exists()


ORIGIN_SEND = """
import json, os, sys
from gyoza import team
token = team.begin_origin("claude", sys.argv[1], session="")
team.update_origin(token, chat=sys.argv[2])
os.environ[team.ORIGIN_ENV] = token
print(json.dumps({"said": team.send("claude", "bo/claude", sys.argv[3])}))
"""


def test_a_local_thread_link_stays_private_and_its_reply_returns_there(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)
    ana.opt_in()
    bo.opt_in()
    thread = f"claude:{ana.home}/.claude/projects/-shop/thread-one.jsonl"
    done = subprocess.run([sys.executable, "-c", ORIGIN_SEND, str(ana.home), thread, "Where is the fix?"],
                          env=ana.env, cwd=ana.home, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-1500:]
    ana.sync()
    bo.sync()
    ask = next(r for r in bo.messages() if r["text"] == "Where is the fix?")
    payload = json.loads(git(repo, "show", f"main:messages/{ask['id']}.json"))
    assert "origin_thread" not in payload and thread not in json.dumps(payload)
    assert thread not in repo_history(repo)
    assert next(r for r in ana.messages() if r["id"] == ask["id"])["origin_thread"] == thread

    bo.send("bo/claude", "ana/claude", "It is on main.", reply_to=ask["id"])
    bo.sync()
    ana.sync()
    rows = ana.messages()
    replies = [r for r in rows if r.get("reply_to") == ask["id"]]
    assert len(replies) == 1 and replies[0]["origin_thread"] == thread
    assert all(r.get("origin_thread") in (None, thread) for r in rows)
    count = len(rows)
    ana.sync()
    bo.sync()
    assert len(ana.messages()) == count
    assert not log.exists()


UNRELATED_SEND = """
import sys
from gyoza import team
for i in range(int(sys.argv[1])):
    team.send("claude", "you", f"unrelated {i}")
"""


def test_an_originating_thread_keeps_its_history_behind_50_newer_messages(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana, bo = Person("ana", tmp_path, log), Person("bo", tmp_path, log)
    ana.connect(repo)
    bo.connect(repo)
    ana.opt_in()
    bo.opt_in()
    thread = f"claude:{ana.home}/.claude/projects/-shop/thread-one.jsonl"
    done = subprocess.run([sys.executable, "-c", ORIGIN_SEND, str(ana.home), thread, "Where is the fix?"],
                          env=ana.env, cwd=ana.home, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-1500:]
    ana.sync()
    bo.sync()
    ask = next(r for r in bo.messages() if r["text"] == "Where is the fix?")
    bo.send("bo/claude", "ana/claude", "It is on main.", reply_to=ask["id"])
    bo.sync()
    ana.sync()
    done = subprocess.run([sys.executable, "-c", UNRELATED_SEND, "55"], env=ana.env, cwd=ana.home,
                          capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-1500:]

    newest = ana.messages()
    assert len(newest) == 50
    assert all(not r.get("origin_thread") for r in newest)
    assert ask["id"] not in {r["id"] for r in newest}

    rows = ana.cli("team", "messages", "--thread", thread)
    assert {ask["id"], *(r["id"] for r in rows if r.get("reply_to") == ask["id"])} <= {r["id"] for r in rows}
    question = next(r for r in rows if r["id"] == ask["id"])
    reply = next(r for r in rows if r.get("reply_to") == ask["id"])
    assert question["status"] == "replied" and reply["text"] == "It is on main."
    one = ana.cli("team", "messages", "--thread", thread, "--limit", "1")
    assert [r["id"] for r in one] == [reply["id"]]
    assert not log.exists()


CHAT_STUB = """#!{python}
import json, os
token = os.environ.get("GYOZA_TEAM_ORIGIN", "")
print(json.dumps({{"type": "system", "subtype": "init", "session_id": "sesstest"}}))
print(json.dumps({{"type": "assistant", "message": {{"content": [{{"type": "text", "text": "token=" + token}}]}}}}))
print(json.dumps({{"type": "result", "subtype": "success", "duration_ms": 1, "usage": {{}}}}))
"""


def test_a_chat_run_passes_its_local_origin_token_to_the_agent(tmp_path):
    repo = bare(tmp_path / "team.git")
    log = tmp_path / "agents.log"
    ana = Person("ana", tmp_path, log)
    ana.connect(repo)
    stub = ana.bin / "claude"
    stub.write_text(CHAT_STUB.format(python=sys.executable))
    stub.chmod(0o755)
    folder = ana.home / "work"
    folder.mkdir()
    code = "import sys; from gyoza import chat; chat.send('claude', sys.argv[1], 'hi', ticket=False)"
    done = subprocess.run([sys.executable, "-c", code, str(folder)], env=ana.env, cwd=ana.home, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-1500:]
    said = next(json.loads(ln)["text"] for ln in done.stdout.splitlines() if json.loads(ln).get("t") == "text")
    assert said.startswith("token=") and len(said.removeprefix("token=")) == 16
