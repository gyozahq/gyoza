"""`gyoza setup` schedules the daytime job, so learning and agent turns go on with the app closed."""

import subprocess
import sys
from pathlib import Path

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
