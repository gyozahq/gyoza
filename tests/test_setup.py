"""`gyoza setup` schedules the daytime job, so learning and agent turns go on with the app closed."""

import subprocess
import sys
from pathlib import Path

import pytest

from gyoza import cli


def test_setup_schedules_watch_and_agent_turns_every_15_minutes(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(sys, "platform", "darwin")
    calls = []
    monkeypatch.setattr(subprocess, "run", lambda cmd, **kw: calls.append(cmd))
    cli.daytime(dry=False)
    body = (tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist").read_text()
    assert "<integer>900</integer>" in body and "watch;" in body and "agent turn" in body
    assert ["launchctl", "load", str(tmp_path / "Library/LaunchAgents/dev.gyoza.daytime.plist")] in calls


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
    with pytest.raises(SystemExit):
        knowledge.share("domain/billing.md", "team:sales")
