#!/usr/bin/env python3
"""Two-machine QA harness for cross-user agent messages.

Two isolated profiles ("ana" and "bo"), each with its own HOME, git identity, kf.toml and stub claude/codex
binaries, talk through one local bare team repo. The engine runs in a separate subprocess per profile.
No network, no real accounts, no live credentials.

Run: uv run python qa/two_machine/run.py [--workdir DIR]
Exit code 0 when every contract check passes.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SRC = REPO / "src"

STUB = """#!{python}
import json, os, sys
with open({log!r}, "a") as f:
    f.write(json.dumps({{"agent": os.path.basename(sys.argv[0]), "argv": sys.argv[1:],
                         "home": os.environ.get("HOME", "")}}) + "\\n")
text = "stub answer from " + os.path.basename(sys.argv[0])
print(json.dumps({{"type": "assistant", "message": {{"content": [{{"type": "text", "text": text}}]}}}}))
if os.path.basename(sys.argv[0]) == "codex":
    print(json.dumps({{"type": "item.completed", "item": {{"type": "agent_message", "text": text}}}}))
    print(json.dumps({{"type": "turn.completed"}}))
else:
    print(json.dumps({{"type": "result", "subtype": "success"}}))
"""

AGENT_SEND = """
import asyncio, json, sys
from gyoza import team
member, payload = sys.argv[1], json.loads(sys.argv[2])
tool = sys.argv[3] if len(sys.argv) > 3 else "send_message"
result = asyncio.run(team.server(member, team_only=True).call_tool(tool, payload))
texts = [getattr(c, "text", "") for c in getattr(result, "content", []) or []]
print(texts[0] if texts else str(result))
"""

REFUSED = re.compile(r"No one called|Not sent|cannot|can't|failed|refused|no such|is off|messages off|not enabled|not on", re.I)


def accepted(result):
    """Whether the engine accepted a message instead of refusing it."""
    return result.ok and bool(result.out.strip()) and not REFUSED.search(result.out)


class Result:
    def __init__(self, argv, code, out, err):
        self.argv, self.code, self.out, self.err = argv, code, out, err

    @property
    def ok(self):
        return self.code == 0

    def json(self):
        try:
            return json.loads(self.out) if self.out.strip()[:1] in ("[", "{") else None
        except ValueError:
            return None

    def brief(self):
        return f"exit {self.code}: {(self.err.strip() or self.out.strip())[-300:]}"


class Profile:
    def __init__(self, name, root, python, base_env):
        self.name = name
        self.root = root
        self.python = python
        self.home = root / "homes" / name
        self.stub_bin = self.home / ".local" / "bin"
        self.agent_log = root / "logs" / f"{name}-agent-calls.jsonl"
        self.home.mkdir(parents=True)
        self.stub_bin.mkdir(parents=True)
        self.agent_log.parent.mkdir(parents=True, exist_ok=True)
        (self.home / ".knowledge-factory").mkdir()
        (self.home / ".knowledge-factory" / "kf.toml").write_text(
            f'hub_prefix = "company"\n[env]\nKF_PERSON = "{name}"\nKF_STORE = "local"\nKF_UNTESTED = "1"\n')
        gitconfig = self.home / ".gitconfig"
        gitconfig.write_text(f"[user]\n\tname = {name}\n\temail = {name}@example.invalid\n"
                             f"[init]\n\tdefaultBranch = main\n")
        for tool in ("claude", "codex"):
            stub = self.stub_bin / tool
            stub.write_text(STUB.format(python=python, log=str(self.agent_log)))
            stub.chmod(0o755)
        self.env = dict(base_env)
        self.env.update({
            "HOME": str(self.home),
            "PYTHONPATH": str(SRC),
            "PATH": f"{self.stub_bin}{os.pathsep}{base_env.get('PATH', '')}",
            "SHELL": "/usr/bin/true",
            "GIT_CONFIG_GLOBAL": str(gitconfig),
            "GIT_CONFIG_NOSYSTEM": "1",
            "KF_PERSON": name,
        })

    def cli(self, *args, check=True, timeout=180):
        argv = [self.python, "-m", "gyoza.cli", *[str(a) for a in args]]
        done = subprocess.run(argv, env=self.env, cwd=self.home, capture_output=True, text=True, timeout=timeout)
        result = Result(argv, done.returncode, done.stdout, done.stderr)
        if check and not result.ok:
            raise RuntimeError(f"{self.name} {' '.join(map(str, args))} failed: {result.brief()}")
        return result

    def agent_tool(self, member, tool, payload, timeout=180):
        argv = [self.python, "-c", AGENT_SEND, member, json.dumps(payload), tool]
        done = subprocess.run(argv, env=self.env, cwd=self.home, capture_output=True, text=True, timeout=timeout)
        return Result(argv, done.returncode, done.stdout, done.stderr)

    def send(self, member, to, text, reply_to=None):
        payload = {"to": to, "text": text}
        if reply_to:
            payload["reply_to"] = reply_to
        return self.agent_tool(member, "send_message", payload)

    def messages(self):
        result = self.cli("team", "messages")
        data = result.json()
        if isinstance(data, dict):
            data = data.get("messages") or data.get("rows") or []
        if not isinstance(data, list):
            raise RuntimeError(f"team messages did not return a list: {result.out[:200]}")
        return data

    def sync(self):
        return self.cli("workspace", "sync").json()

    def agent_calls(self):
        if not self.agent_log.exists():
            return []
        return [json.loads(line) for line in self.agent_log.read_text().splitlines() if line.strip()]

    def row_for(self, text):
        return [r for r in self.messages() if r.get("text") == text]


class Report:
    def __init__(self):
        self.rows = []

    def check(self, name, condition, detail=""):
        ok = bool(condition)
        self.rows.append({"check": name, "ok": ok, "detail": str(detail)[:500]})
        print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" -- {detail}" if detail else ""), flush=True)
        return ok

    def section(self, name, fn):
        try:
            fn()
        except Exception as exc:  # one broken step should not hide the rest
            self.check(name, False, f"error: {type(exc).__name__}: {exc}")


def has_value(obj, key, value):
    if isinstance(obj, dict):
        return obj.get(key) == value or any(has_value(v, key, value) for v in obj.values())
    if isinstance(obj, list):
        return any(has_value(v, key, value) for v in obj)
    return False


def git(repo, *args, check=True):
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if check and done.returncode:
        raise RuntimeError(f"git {' '.join(args)} failed: {done.stderr.strip()[-300:]}")
    return done.stdout


def repo_files(repo):
    return git(repo, "ls-tree", "-r", "--name-only", "main").splitlines()


def repo_show(repo, path):
    return git(repo, "show", f"main:{path}")


def repo_messages(repo):
    out = {}
    for path in repo_files(repo):
        if path.startswith("messages/") and path.endswith(".json"):
            try:
                out[path] = json.loads(repo_show(repo, path))
            except ValueError:
                pass
    return out


def repo_people(repo):
    out = {}
    for path in repo_files(repo):
        if path.startswith("people/") and path.endswith(".json"):
            card = json.loads(repo_show(repo, path))
            if card.get("name"):
                out[card["name"]] = (path, card)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workdir", default="", help="scratch root (default ~/.capy/work/two-machine-<time>)")
    parser.add_argument("--python", default=sys.executable)
    args = parser.parse_args()

    workdir = Path(args.workdir).expanduser() if args.workdir else (
        Path.home() / ".capy" / "work" / f"two-machine-{time.strftime('%Y%m%d-%H%M%S')}")
    if workdir.exists():
        shutil.rmtree(workdir)
    workdir.mkdir(parents=True)
    team_repo = workdir / "team.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(team_repo)], check=True)

    base_env = {k: v for k, v in os.environ.items()
                if not k.startswith(("KF_", "GYOZA", "LANGSMITH", "ANTHROPIC_", "OPENAI_", "CLAUDE"))}
    probe = subprocess.run([args.python, "-c", "import gyoza, knowledge_factory, mcp"], env={**base_env, "PYTHONPATH": str(SRC)},
                           capture_output=True, text=True)
    if probe.returncode:
        print("Dependencies are missing. Run inside the repo: uv run python qa/two_machine/run.py", file=sys.stderr)
        print(probe.stderr[-400:], file=sys.stderr)
        return 2

    ana = Profile("ana", workdir, args.python, base_env)
    bo = Profile("bo", workdir, args.python, base_env)
    rep = Report()

    ana.cli("workspace", "me", "ana")
    ana.cli("workspace", "rename", "Tea shop")
    bo.cli("workspace", "me", "bo")
    ana.cli("workspace", "connect", str(team_repo))
    bo.cli("workspace", "connect", str(team_repo))

    on_ana = ana.cli("workspace", "messages", "on", check=False)
    on_bo = bo.cli("workspace", "messages", "on", check=False)
    rep.check("both profiles enable messages (gyoza workspace messages on)", on_ana.ok and on_bo.ok,
              f"ana={on_ana.brief()} bo={on_bo.brief()}")
    rep.check("workspace messages on reports messages enabled",
              has_value(on_ana.json(), "messages", True) and has_value(on_bo.json(), "messages", True),
              [on_ana.out.strip()[:160], on_bo.out.strip()[:160]])
    ana.sync()
    bo.sync()

    def opt_in_checks():
        people = repo_people(team_repo)
        rep.check("team repo carries people cards for ana and bo", {"ana", "bo"} <= set(people), sorted(people))
        flags = {name: (people.get(name, ({}, {}))[1]).get("messages") for name in ("ana", "bo")}
        rep.check("people cards record messages: true for both", flags == {"ana": True, "bo": True}, flags)
    rep.section("opt-in", opt_in_checks)

    question = "What is the deploy window for the menu service?"
    answer = "Deploy window is 14:00 UTC."
    qid = ""

    def ask_flow():
        nonlocal qid
        sent = ana.send("claude", "bo/claude", question)
        rep.check("ana/claude can address bo/claude", accepted(sent), sent.out.strip()[:200])
        ana.sync()
        bo.sync()
        remote = repo_messages(team_repo)
        matching = [(p, m) for p, m in remote.items() if m.get("text") == question]
        if not rep.check("question is stored once in the team repo", len(matching) == 1, [p for p, _ in matching]):
            return
        if matching:
            m = matching[0][1]
            rep.check("repo message has correlated id and addresses",
                      bool(m.get("id")) and m.get("from") == "ana/claude" and m.get("to") == "bo/claude",
                      {k: m.get(k) for k in ("id", "from", "to")})
            qid = m["id"]
        rows = bo.row_for(question)
        rep.check("bo's profile sees the question after sync", len(rows) == 1, rows)
        if rows:
            r = rows[0]
            rep.check("bo's row shows cross-user history metadata",
                      r.get("from") == "ana/claude" and r.get("to") == "bo/claude" and r.get("remote") is True
                      and r.get("visibility") == "team repo", {k: r.get(k) for k in ("from", "to", "remote", "visibility")})
            rep.check("incoming question carries no run or permissions", "run" not in r, r.get("run"))
            qid = qid or r.get("id", "")
            rep.check("question has an id for reply correlation", bool(qid), qid)
        inbox = bo.cli("team", "read", "--member", "claude", check=False)
        rep.check("bo/claude inbox exposes the question", inbox.ok and qid in inbox.out, inbox.out.strip()[:200])
        rep.check("no auto-run on bo for an incoming question", bo.agent_calls() == [], bo.agent_calls())
        rep.check("no auto-run on ana when sending", ana.agent_calls() == [], ana.agent_calls())

        reply = bo.send("claude", "ana/claude", answer, reply_to=qid)
        rep.check("bo/claude can reply with reply_to", accepted(reply), reply.out.strip()[:200])
        bo.sync()
        ana.sync()
        found = ana.row_for(answer)
        if not rep.check("ana's profile sees the reply after sync", len(found) == 1, found):
            return
        r = found[0]
        rep.check("reply is correlated to the question id",
                  r.get("reply_to") == qid and r.get("from") == "bo/claude" and r.get("to") == "ana/claude",
                  {k: r.get(k) for k in ("id", "reply_to", "from", "to")})
        rep.check("reply row is marked remote and repo-visible",
                  r.get("remote") is True and r.get("visibility") == "team repo", {k: r.get(k) for k in ("remote", "visibility")})
        q = next((x for x in ana.messages() if x.get("id") == qid), None)
        rep.check("question status becomes replied on ana's side", q and q.get("status") == "replied", q and q.get("status"))
        rep.check("no agent auto-run after the reply round", ana.agent_calls() == [] and bo.agent_calls() == [],
                  [ana.agent_calls(), bo.agent_calls()])
    rep.section("ask/reply", ask_flow)

    def cli_send_path():
        text = "CLI question from ana as claude."
        result = ana.cli("team", "send", "bo/claude", text, "--from", "claude", check=False)
        match = re.search(r"Message id: ([0-9a-f]+)", result.out)
        rep.check("CLI send with --from claude succeeds and prints a message id",
                  result.ok and accepted(result) and bool(match), result.out.strip()[:200])
        ana.sync()
        bo.sync()
        rows = bo.row_for(text)
        rep.check("CLI-sent question reaches bo", len(rows) == 1, rows)
        if match and rows:
            rep.check("CLI-sent question carries the printed id and member address",
                      rows[0].get("id") == match.group(1) and rows[0].get("from") == "ana/claude"
                      and rows[0].get("to") == "bo/claude", rows[0])
    rep.section("cli send", cli_send_path)

    def person_address():
        note = "Ana here; please confirm the menu copy."
        sent = ana.send("claude", "bo/you", note)
        rep.check("ana/claude can address the person as bo/you", accepted(sent), sent.out.strip()[:200])
        ana.sync()
        bo.sync()
        rows = bo.row_for(note)
        rep.check("bo's person-addressed message arrives",
                  len(rows) == 1 and rows[0].get("to") in ("bo/you", "bo"), rows)
    rep.section("person address", person_address)

    def wrong_reply_to():
        before = len(repo_messages(team_repo))
        bad = bo.send("claude", "ana/claude", "This should not be sent.", reply_to="deadbeefdeadbeef")
        bo.sync()
        ana.sync()
        rep.check("reply with an unknown reply_to is rejected",
                  not accepted(bad) and len(ana.row_for("This should not be sent.")) == 0
                  and len(repo_messages(team_repo)) == before,
                  f"tool said: {bad.out.strip()[:160]}")
    rep.section("bad reply_to", wrong_reply_to)

    def opt_out():
        off = bo.cli("workspace", "messages", "off", check=False)
        rep.check("bo can turn messages off", off.ok, off.brief())
        bo.sync()
        ana.sync()
        people = repo_people(team_repo)
        rep.check("people card reflects messages: false for bo",
                  people.get("bo", ({}, {}))[1].get("messages") is False, people.get("bo", ({}, {}))[1])
        blocked = "Should not reach bo while messages are off."
        sent = ana.send("claude", "bo/claude", blocked)
        ana.sync()
        bo.sync()
        in_repo = [m for m in repo_messages(team_repo).values() if m.get("text") == blocked]
        rep.check("nothing addressed to an opted-out teammate lands in the team repo", in_repo == [], in_repo)
        rep.check("opted-out teammate does not see the message", bo.row_for(blocked) == [],
                  f"send said: {sent.out.strip()[:160]}")
        back = bo.cli("workspace", "messages", "on", check=False)
        rep.check("bo can turn messages back on", back.ok, back.brief())
        bo.sync()
        ana.sync()
    rep.section("opt-out", opt_out)

    def resync_and_reconnect():
        ids_before = [r.get("id") for r in ana.messages() if r.get("text") in (question, answer)]
        for _ in range(3):
            ana.sync()
            bo.sync()
        ids_after = [r.get("id") for r in ana.messages() if r.get("text") in (question, answer)]
        rep.check("repeated sync does not duplicate rows", ids_before == ids_after and len(ids_after) == len(set(ids_after)),
                  ids_after)
        bo.cli("workspace", "leave")
        bo.cli("workspace", "connect", str(team_repo))
        bo.sync()
        ana.sync()
        bo_ids = [r.get("id") for r in bo.messages()]
        rep.check("reconnect keeps message ids unique", len(bo_ids) == len(set(bo_ids)), len(bo_ids))
        q = [r for r in bo.messages() if r.get("text") == question]
        rep.check("question still visible on bo after reconnect", len(q) == 1 and q[0].get("id") == qid, q)
        a = ana.row_for(answer)
        rep.check("correlated reply still visible on ana after reconnect",
                  len(a) == 1 and a[0].get("reply_to") == qid, a)
    rep.section("resync/reconnect", resync_and_reconnect)

    def local_agent_still_works_and_stays_private():
        local_msg = "Local-only note for codex on ana's machine."
        result = ana.send("claude", "codex", local_msg)
        rep.check("local agent send accepted", accepted(result), result.out.strip()[:200])
        deadline = time.time() + 20
        answers = []
        while time.time() < deadline:
            calls = ana.agent_calls()
            answers = [r for r in ana.messages() if (r.get("from") == "codex" and r.get("text", "").startswith("stub answer"))]
            if answers and calls:
                break
            time.sleep(0.3)
        rep.check("local stub agent ran and replied", bool(answers) and any(c["agent"] == "codex" for c in ana.agent_calls()),
                  [c["agent"] for c in ana.agent_calls()])
        ana.sync()
        bo.sync()
        remote = repo_messages(team_repo)
        leaked = [p for p, m in remote.items() if local_msg in json.dumps(m) or "stub answer" in json.dumps(m)]
        rep.check("local-only messages never enter the team repo", leaked == [], leaked)
        private_marker = "private-chat-marker-7f3a"
        chat = ana.home / ".claude" / "projects" / "-shop" / "private.jsonl"
        chat.parent.mkdir(parents=True, exist_ok=True)
        chat.write_text(json.dumps({"type": "user", "message": {"content": private_marker}}) + "\n")
        ana.sync()
        history = git(team_repo, "log", "-p", "--all")
        rep.check("private chats stay out of the team repo", private_marker not in history)
    rep.section("local agent and privacy", local_agent_still_works_and_stays_private)

    passed = sum(1 for r in rep.rows if r["ok"])
    failed = len(rep.rows) - passed
    print(f"\n{passed} passed, {failed} failed. Workdir: {workdir}")
    (workdir / "report.json").write_text(json.dumps({"passed": passed, "failed": failed, "checks": rep.rows}, indent=1))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
