"""Connector add, remove, toggle and sign-in call each tool's own mcp command, and never echo keys."""

import json
import subprocess

from gyoza import chat


def test_add_builds_stdio_and_http_mcp_commands():
    assert chat.connector_argv("claude", "add", "notes", "npx -y notes-mcp") == [
        "claude", "mcp", "add", "--scope", "user", "notes", "--", "npx", "-y", "notes-mcp"]
    assert chat.connector_argv("codex", "add", "notes", "npx -y notes-mcp") == [
        "codex", "mcp", "add", "notes", "--", "npx", "-y", "notes-mcp"]
    assert chat.connector_argv("claude", "add", "docs", "https://mcp.example.com/mcp") == [
        "claude", "mcp", "add", "--scope", "user", "--transport", "http", "docs", "https://mcp.example.com/mcp"]
    assert chat.connector_argv("codex", "add", "docs", "https://mcp.example.com/mcp") == [
        "codex", "mcp", "add", "docs", "--url", "https://mcp.example.com/mcp"]


def test_remove_toggle_and_login_build_mcp_commands(monkeypatch):
    seen = []

    def run(argv, timeout=90):
        seen.append(argv)
        return subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr(chat, "connectors", lambda: [])
    monkeypatch.setattr(chat, "_mcp_run", run)
    chat.manage_connectors("remove", "docs", "both")
    chat.manage_connectors("off", "docs", "claude")
    chat.manage_connectors("on", "docs", "codex")
    chat.login_connector("claude", "docs")
    chat.login_connector("codex", "docs")
    assert seen == [
        ["claude", "mcp", "remove", "docs"],
        ["codex", "mcp", "remove", "docs"],
        ["claude", "mcp", "disable", "docs"],
        ["codex", "mcp", "enable", "docs"],
        ["claude", "mcp", "login", "docs"],
        ["codex", "mcp", "login", "docs"],
    ]


def test_connector_commands_do_not_echo_keys(monkeypatch, capsys):
    secret = "Bearer super-secret-token"

    def run(argv, timeout=90):
        return subprocess.CompletedProcess(argv, 1, f"Authorization: {secret}", f"api_key={secret}")

    monkeypatch.setattr(chat, "connectors", lambda: [])
    monkeypatch.setattr(chat, "_mcp_run", run)
    try:
        chat.manage_connectors("add", "docs", "claude", "https://mcp.example.com/mcp")
        raise AssertionError("add should fail")
    except ValueError as e:
        assert secret not in str(e) and "Bearer" not in str(e)
    try:
        chat.login_connector("codex", "docs")
        raise AssertionError("login should fail")
    except ValueError as e:
        assert secret not in str(e)
    out = capsys.readouterr()
    assert secret not in out.out and secret not in out.err
    assert "header" not in json.dumps(chat.connector_argv("claude", "add", "docs", "https://mcp.example.com/mcp"))
