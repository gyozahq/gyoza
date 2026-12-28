"""`gyoza setup` and turning learning on in the app both schedule the daytime job, so learning and agent turns
go on with the app closed."""

import io
import plistlib
import subprocess
import sys
from pathlib import Path

import pytest

from gyoza import cli, web


def test_setup_schedules_watch_and_agent_turns_independently(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(sys, "platform", "darwin")
    calls = []
    monkeypatch.setattr(subprocess, "run", lambda cmd, **kw: calls.append(cmd))
    cli.daytime(dry=False)
    body = (tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist").read_text()
    assert "<integer>900</integer>" in body and "watch" in body
    job = plistlib.loads((tmp_path / "Library/LaunchAgents/dev.gyoza.agents.plist").read_bytes())
    assert job["StartInterval"] == 60 and job["RunAtLoad"]
    assert job["ProgramArguments"][1:] == ["agent", "turn", "--dispatch"]
    assert ["launchctl", "load", str(tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist")] in calls

    # Turning learning on from the app or the browser installs the same job, and names each step that failed.
    (tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist").unlink()
    monkeypatch.setenv("KF_CONFIG", str(tmp_path / "kf.toml"))
    monkeypatch.setenv("PATH", "/usr/bin")
    monkeypatch.delenv("LANGSMITH_API_KEY", raising=False)
    monkeypatch.setattr("gyoza.chat._env", lambda: {"PATH": "/usr/bin"})
    monkeypatch.setattr("knowledge_factory.setup.setup", lambda *_, **__: ["$ claude plugin install x", "  (failed: no git)"])
    monkeypatch.setattr("shutil.which", lambda _: None)
    monkeypatch.setattr("sys.stdin", io.StringIO("{}"))
    with pytest.raises(SystemExit, match="Connect Claude Code or Codex first"):
        cli.main(["learning", "on"])
    monkeypatch.setattr("shutil.which", lambda name: f"/bin/{name}")
    monkeypatch.setattr("sys.stdin", io.StringIO("{}"))  # no key: it stays on this computer
    assert web.allowed(["learning", "on"]) and cli.main(["learning", "on"]) == 0
    assert "claude plugin install x (failed: no git)" in capsys.readouterr().out
    assert (tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist").exists()

    # Turning learning off removes its settings and the jobs that learn; agent checks stay.
    (tmp_path / "kf.toml").write_text('[env]\nKF_PERSON = "ana"\nKF_STORE = "local"\n')
    nightly = tmp_path / "Library/LaunchAgents/com.knowledge-factory.nightly.plist"
    nightly.write_text("nightly")
    calls.clear()
    assert web.allowed(["learning", "off"]) and cli.main(["learning", "off"]) == 0
    assert "Learning is off." in capsys.readouterr().out
    saved = (tmp_path / "kf.toml").read_text()
    assert "KF_PERSON" not in saved and 'KF_STORE = "local"' in saved
    assert not (tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist").exists() and not nightly.exists()
    assert (tmp_path / "Library/LaunchAgents/dev.gyoza.agents.plist").exists()
    assert ["launchctl", "unload", str(nightly)] in calls


def test_a_person_can_share_what_an_agent_learned_with_a_team_and_with_everyone(tmp_path, monkeypatch):
    import tomllib
    from types import SimpleNamespace

    from knowledge_factory import config, hub
    from knowledge_factory.traces import pseudonym

    from gyoza import knowledge

    monkeypatch.setattr(config, "HOME", tmp_path)
    monkeypatch.setenv("KF_CONFIG", str(tmp_path / "kf.toml"))
    monkeypatch.setenv("KF_PERSON", "ana")
    monkeypatch.setenv("LANGSMITH_API_KEY", "test")
    own, sent, live = f"person:{pseudonym('ana')}", {}, []

    class Store:
        def __init__(self, *_):
            pass

        def kb(self, scope):
            files = {"domain/billing.md": "Refunds take 5 days."} if scope == own else sent.get(scope, {})
            return SimpleNamespace(pull=lambda *_: SimpleNamespace(files=files, commit="c1"),
                                   push=lambda new, parent=None: sent.setdefault(scope, {}).update(new), promote=lambda _: live.append(scope))
    monkeypatch.setattr(hub, "Store", Store)

    knowledge.set_teams("ana", ["design"])
    assert [(p["scope"], p["yes"], p["nobody"]) for p in knowledge.places()["places"]] == [("org", False, True), ("team:design", True, False)]
    assert "live now" in knowledge.share("domain/billing.md", "team:design") and "live now" in knowledge.share("domain/billing.md", "org")
    assert live == ["team:design", "org"] and sent["org"] == {"domain/billing.md": "Refunds take 5 days."}
    assert tomllib.loads((tmp_path / "kf.toml").read_text()) == {"people": {"ana": ["design"]}, "owners": {"org": ["ana"]}}
    with pytest.raises(SystemExit, match="Join or create a team in Settings › Team and copies first"):
        knowledge.share("domain/billing.md", "team:sales")
    # Before learning is on, sharing says to turn it on instead of saying the person is not in the organization.
    monkeypatch.delenv("KF_PERSON")
    with pytest.raises(SystemExit, match="Turn on learning first"):
        knowledge.share("domain/billing.md", "org")


def test_setup_schedules_with_cron_on_linux_and_degrades_when_cron_is_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(sys, "platform", "linux")
    calls = []

    class Done:
        returncode = 0
        stdout = ""

    def run(cmd, **kw):
        calls.append((cmd, kw.get("input", "")))
        return Done()

    monkeypatch.setattr(subprocess, "run", run)
    out = cli.daytime(dry=False)
    assert "cron:" in out and "agent turn" in out
    assert [cmd for cmd, _ in calls] == [["crontab", "-l"], ["crontab", "-"]]
    assert "agent turn" in calls[1][1]
    assert not (tmp_path / "Library").exists()

    def missing(cmd, **kw):
        raise FileNotFoundError(cmd[0])

    monkeypatch.setattr(subprocess, "run", missing)
    assert "gyoza host --systemd" in cli.daytime(dry=False)
    from gyoza import knowledge
    monkeypatch.setenv("KF_CONFIG", str(tmp_path / "kf.toml"))
    monkeypatch.setattr(knowledge.shutil, "which", lambda name: None)
    assert knowledge.turn_off() == "Learning is off."
    from knowledge_factory import cli as kf
    from gyoza import host
    seen = []
    monkeypatch.setattr(host, "cron_missing", lambda: True)
    monkeypatch.setattr(kf, "main", lambda argv: seen.append(argv) or 0)
    monkeypatch.setattr(cli, "setup_link", lambda: None)
    monkeypatch.setattr(cli, "daytime", lambda dry: "")
    assert cli.main(["setup", "--local", "--nightly"]) == 0
    assert seen == [["setup", "--local"]]


def test_help_is_gyozas(capsys):
    from gyoza import cli

    for argv in ([], ["-h"], ["--help"]):
        assert cli.main(argv) == 0
        out = capsys.readouterr().out
        assert out.startswith("usage: gyoza") and "web" in out and "kf" not in out.split()


def test_a_sign_in_shows_its_address_and_takes_the_pasted_code(tmp_path, monkeypatch):
    import json
    import threading
    import urllib.request
    from http.server import ThreadingHTTPServer

    from gyoza import web

    # Stands in for the tool: it prints the address, asks for the code without a newline and reads one line.
    claude = tmp_path / "claude"
    claude.write_text('#!/bin/sh\necho "visit: https://claude.example/authorize?x=1"\nprintf "Paste code > "\nread code\necho "got $code"\n')
    shell = tmp_path / "shell"
    shell.write_text(f'#!/bin/sh\n[ "$1" = -lc ] && exec printf %s "{tmp_path}"\nexec /bin/sh "$@"\n')
    claude.chmod(0o755)
    shell.chmod(0o755)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SHELL", str(shell))
    server = ThreadingHTTPServer(("127.0.0.1", 0), web.handler(lambda key: True, lambda host: True))
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def post(path, body):
        ask = urllib.request.Request(f"http://127.0.0.1:{server.server_port}{path}", json.dumps(body).encode())
        return urllib.request.urlopen(ask, timeout=30)

    with post("/connect", ["run1", "claude", "login"]) as lines:
        assert "https://claude.example/authorize?x=1" in json.loads(lines.readline())["text"]
        post("/reply", ["run1", {"code": "abc#def"}]).close()
        rest = [json.loads(line) for line in lines]
    server.shutdown()
    assert "got abc#def" in rest[0]["text"] and rest[-1]["code"] == 0
