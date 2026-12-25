"""Connectors: a thread leaves some off, a tool call names its connector, and adding, removing and switching
go through each tool's own mcp command without echoing keys or damaging its config."""

import json
import subprocess
from pathlib import Path

import pytest

from gyoza import chat


def done(code=0, out="", err=""):
    return subprocess.CompletedProcess([], code, out, err)


def test_turning_a_connector_off_for_a_thread_drops_only_that_one(tmp_path):
    home = Path.home()
    (home / ".claude.json").write_text(json.dumps({"mcpServers": {
        "github": {"command": "gh-mcp", "env": {"TOKEN": "secret-value"}},
        "slack": {"command": "slack-mcp"},
    }}))
    (home / ".codex").mkdir(exist_ok=True)
    (home / ".codex" / "config.toml").write_text(
        '[mcp_servers.github]\ncommand = "gh-mcp"\n\n[mcp_servers.slack]\ncommand = "slack-mcp"\n')
    chat.NAMES.parent.mkdir(parents=True, exist_ok=True)
    chat.NAMES.write_text(json.dumps(["claude.ai Slack", "claude.ai Gmail"]))
    folder = str(tmp_path)

    assert "--disallowedTools" not in chat.command("claude", folder, "Hi")
    assert chat.command("codex", folder, "Hi") == chat.command("codex", folder, "Hi", off=[])

    claude = chat.command("claude", folder, "Hi", off=["slack"])
    assert claude[claude.index("--disallowedTools") + 1] == "mcp__claude_ai_Slack__*,mcp__slack__*"
    assert "--strict-mcp-config" not in claude and "secret-value" not in " ".join(claude)

    codex = chat.command("codex", folder, "Hi", off=["slack", "gmail"])
    assert [a for a in codex if "mcp_servers." in a] == ["mcp_servers.slack.enabled=false"]

    call = list(chat._claude({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "1", "name": "mcp__github__search", "input": {}}]}}, set()))
    assert call[0]["connector"] == "github"
    call = list(chat._codex({"type": "item.completed", "item": {
        "type": "mcp_tool_call", "id": "2", "server": "github", "tool": "search", "arguments": {}, "result": {}}}))
    assert call[0]["connector"] == "github"


def test_managing_connectors_uses_each_tools_own_command_and_keeps_its_config(monkeypatch):
    seen = []
    monkeypatch.setattr(chat, "connectors", lambda: [])
    monkeypatch.setattr(chat, "_mcp_run", lambda argv, timeout=90: seen.append(argv) or done())
    chat.manage_connectors("add", "docs", "both", "https://mcp.example.com/mcp")
    chat.manage_connectors("remove", "docs", "both")
    chat.login_connector("codex", "docs")
    assert seen == [
        ["claude", "mcp", "add", "--scope", "user", "--transport", "http", "docs", "https://mcp.example.com/mcp"],
        ["codex", "mcp", "add", "docs", "--url", "https://mcp.example.com/mcp"],
        ["claude", "mcp", "remove", "docs"],
        ["codex", "mcp", "remove", "docs"],
        ["codex", "mcp", "login", "docs"],
    ]

    # Codex without `mcp disable`: only the chosen server changes.
    config = Path.home() / ".codex" / "config.toml"
    config.parent.mkdir(exist_ok=True)
    config.write_text("[mcp_servers.docs]\nenabled = true\n\n[mcp_servers.other]\nenabled = true\n")
    monkeypatch.setattr(chat, "_mcp_run", lambda argv, timeout=90: done(2, err="error: unrecognized subcommand"))
    monkeypatch.delenv("CODEX_HOME", raising=False)
    chat.manage_connectors("off", "docs", "codex")
    assert config.read_text() == "[mcp_servers.docs]\nenabled = false\n\n[mcp_servers.other]\nenabled = true\n"

    # Claude without `mcp disable`: a settings file that cannot be read is left alone.
    settings = Path.home() / ".claude.json"
    settings.write_text("{half written")
    monkeypatch.setattr(chat, "_mcp_run", lambda argv, timeout=90: done(1, err="error: unknown command 'disable'"))
    with pytest.raises(ValueError):
        chat.manage_connectors("off", "docs", "claude")
    assert settings.read_text() == "{half written"

    secret = "Bearer super-secret-token"
    monkeypatch.setattr(chat, "_mcp_run", lambda argv, timeout=90: done(1, f"Authorization: {secret}", f"api_key={secret}"))
    with pytest.raises(ValueError) as failed:
        chat.login_connector("codex", "docs")
    assert "secret" not in str(failed.value)
