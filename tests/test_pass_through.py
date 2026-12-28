"""Pass-through: the person's own threads get only their tool's own modes; runs nobody watches keep the sandbox."""

import json
import subprocess

from gyoza import chat, lead, mainchat, team


def _settings(cmd):
    return json.loads(cmd[cmd.index("--settings") + 1]) if "--settings" in cmd else {}


def test_own_threads_get_no_extra_sandbox(tmp_path):
    folder = str(tmp_path)
    (tmp_path / "Cargo.toml").write_text("[package]\nname = 'x'\n")
    for access, mode in [("plan", "plan"), ("ask", "default"), ("edit", "acceptEdits"), ("full", "bypassPermissions")]:
        cmd = chat.command("claude", folder, "run npm install", access=access)
        assert cmd[cmd.index("--permission-mode") + 1] == mode
        assert "sandbox" not in _settings(cmd) and "permissions" not in _settings(cmd)
        assert not any("There is no network" in x for x in cmd) and "--append-system-prompt" not in cmd
    # Leaving rules out still passes settings, never a sandbox.
    ruled = chat.command("claude", folder, "hi", without=["rules"])
    assert _settings(ruled)["claudeMdExcludes"] and "sandbox" not in _settings(ruled)
    assert "There is no network" not in " ".join(chat.command("claude", folder, "hi", main=True))


def test_unattended_runs_keep_the_sandbox(tmp_path):
    folder = str(tmp_path)
    cmd = chat.command("claude", folder, "run the tests", access="edit", unattended=True)
    box = _settings(cmd)["sandbox"]
    assert box["enabled"] is True and box["allowUnsandboxedCommands"] is False and box["failIfUnavailable"] is True
    assert _settings(cmd)["permissions"]["blockReadsOutsideWorkingDirectories"] is True
    assert "There is no network" in cmd[cmd.index("--append-system-prompt") + 1]
    assert "There is no network" in " ".join(chat.command("claude", folder, "hi", main=True, unattended=True))
    # Plan and full access stay as they were for unattended runs too.
    assert "sandbox" not in _settings(chat.command("claude", folder, "plan", access="plan", unattended=True))
    assert "sandbox" not in _settings(chat.command("claude", folder, "go", access="full", unattended=True))


def _sent(monkeypatch, tmp_path, **kw):
    seen = {}

    def popen(cmd, env=None, **_):
        seen.update(cmd=cmd, env=env)
        raise FileNotFoundError

    monkeypatch.setattr(subprocess, "Popen", popen)
    (tmp_path / ".venv").mkdir(exist_ok=True)
    chat.send("claude", str(tmp_path), "run npm install", out=open("/dev/null", "w"), ticket=False, **kw)
    return seen


def test_send_adds_the_sandbox_only_when_nobody_watches(monkeypatch, tmp_path):
    own = _sent(monkeypatch, tmp_path)
    assert "sandbox" not in _settings(own["cmd"]) and "UV_NO_SYNC" not in own["env"]
    worker = _sent(monkeypatch, tmp_path, unattended=True)
    assert _settings(worker["cmd"])["sandbox"]["enabled"] is True and worker["env"]["UV_NO_SYNC"] == "1"
    reviewer = _sent(monkeypatch, tmp_path, reviewer=True)
    box = _settings(reviewer["cmd"])["sandbox"]
    assert box["enabled"] is True and box["network"] == {"allowLocalBinding": True}


def test_unattended_callers_ask_for_the_sandbox(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(chat, "send", lambda *a, **k: calls.append(k) or 0)
    team._run("claude", {"from": "you", "text": "hi", "run": {"access": "edit", "folder": str(tmp_path)}})
    assert calls[-1]["unattended"] is True
    lead._reviewer("claude", str(tmp_path), "review")
    assert calls[-1]["reviewer"] is True
    transcript = tmp_path / "chat" / ("a" * 36 + ".jsonl")
    transcript.parent.mkdir()
    transcript.write_text("")
    monkeypatch.setattr(mainchat, "wakes", lambda: [{"id": "w1", "next": 0, "every": 0, "folder": str(tmp_path),
                                                     "chat": f"claude:{transcript}", "message": "check"}])
    monkeypatch.setattr(mainchat, "_save", lambda items: None)
    mainchat.wake(now=1)
    assert calls[-1]["unattended"] is True and calls[-1]["main"] is True


def test_ticket_workers_ask_for_the_sandbox(monkeypatch, tmp_path):
    from gyoza import git, tickets

    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (["init", "-qb", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    tid = tickets.add(str(repo), "Fix the title")["id"]
    tickets.begin(tid)
    calls = []
    monkeypatch.setattr(chat, "send", lambda *a, **k: calls.append(k) or 1)
    tickets.run(tid, "claude", out=open("/dev/null", "w"))
    assert calls[-1]["unattended"] is True
