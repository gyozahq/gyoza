"""A thread can leave connectors off, and an MCP tool call names the connector that ran it."""

import json
from pathlib import Path

from gyoza import chat


def test_turning_a_connector_off_filters_claude_and_codex_and_leaves_the_default_alone(tmp_path, monkeypatch):
    home = Path.home()
    (home / ".claude.json").write_text(json.dumps({"mcpServers": {
        "github": {"command": "gh-mcp", "env": {"TOKEN": "secret-value"}},
        "slack": {"command": "slack-mcp"},
    }}))
    (home / ".codex").mkdir()
    (home / ".codex" / "config.toml").write_text(
        '[mcp_servers.github]\ncommand = "gh-mcp"\n\n[mcp_servers.slack]\ncommand = "slack-mcp"\n')
    folder = str(tmp_path)

    claude_all = chat.command("claude", folder, "Hi")
    assert "--mcp-config" not in claude_all and "--strict-mcp-config" not in claude_all
    assert chat.command("codex", folder, "Hi") == chat.command("codex", folder, "Hi", off=[])
    assert not any("mcp_servers." in a for a in chat.command("codex", folder, "Hi"))

    claude = chat.command("claude", folder, "Hi", off=["slack"])
    assert "--strict-mcp-config" in claude
    kept = json.loads(Path(claude[claude.index("--mcp-config") + 1]).read_text())["mcpServers"]
    assert "github" in kept and "slack" not in kept
    assert "secret-value" not in " ".join(claude)

    codex = chat.command("codex", folder, "Hi", off=["slack"])
    assert "-c" in codex and "mcp_servers.slack.enabled=false" in codex
    assert "mcp_servers.github.enabled=false" not in codex
    assert "secret-value" not in " ".join(codex)


def test_an_mcp_tool_call_names_its_connector():
    claude = list(chat._claude({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "1", "name": "mcp__github__search", "input": {"q": "gyoza"}}]}}, set()))
    assert claude == [{"t": "tool", "id": "1", "name": "mcp__github__search", "input": {"q": "gyoza"}, "connector": "github"}]

    codex = list(chat._codex({"type": "item.completed", "item": {
        "type": "mcp_tool_call", "id": "2", "server": "github", "tool": "search",
        "arguments": {"q": "gyoza"}, "result": {"ok": True}}}))
    assert codex[0]["connector"] == "github" and codex[0]["name"] == "search"
    assert "secret" not in json.dumps(codex)
