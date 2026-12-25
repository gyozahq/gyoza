"""Helpers keep their own call ids, and a reopened thread shows each helper's steps under that call."""

import json

from knowledge_factory import importer

from gyoza import chat, local


def test_parallel_tool_results_keep_their_own_call_ids():
    hooked = set()
    first = list(chat._claude({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "read-a", "name": "Read", "input": {"file_path": "a.txt"}}]}}, hooked))
    second = list(chat._claude({"type": "assistant", "parent_tool_use_id": "agent-1", "message": {"content": [
        {"type": "tool_use", "id": "read-b", "name": "Read", "input": {"file_path": "b.txt"}}]}}, hooked))
    later = list(chat._claude({"type": "user", "parent_tool_use_id": "agent-1", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "read-b", "content": "from b"}]}}, hooked))
    earlier = list(chat._claude({"type": "user", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "read-a", "content": "from a"}]}}, hooked))
    events = first + second + later + earlier
    calls = {}
    for e in events:
        chat.add_images(e, calls, set(), ".", 0)
    assert [(e["t"], e.get("id"), e.get("parent_tool_use_id"), e.get("text")) for e in events] == [
        ("tool", "read-a", None, None),
        ("tool", "read-b", "agent-1", None),
        ("output", "read-b", "agent-1", "from b"),
        ("output", "read-a", None, "from a"),
    ]


def test_reopened_thread_puts_each_helper_under_its_own_call(monkeypatch, tmp_path):
    root = tmp_path / "claude"
    project = root / "-site"
    project.mkdir(parents=True)
    site = tmp_path / "site"
    site.mkdir()
    session = project / "chat.jsonl"
    helpers = project / "chat" / "subagents"
    helpers.mkdir(parents=True)
    session.write_text("\n".join(json.dumps(d) for d in [
        {"type": "user", "cwd": str(site), "message": {"content": "read both files"}},
        {"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "agent-1", "name": "Agent", "input": {"description": "Read a.txt", "prompt": "Read a.txt"}},
            {"type": "tool_use", "id": "agent-2", "name": "Agent", "input": {"description": "Read b.txt", "prompt": "Read b.txt"}}]}},
        {"type": "user", "toolUseResult": {"agentId": "h1"}, "message": {"content": [
            {"type": "tool_result", "tool_use_id": "agent-1", "content": "alpha"}]}},
        {"type": "user", "toolUseResult": {"agentId": "h2"}, "message": {"content": [
            {"type": "tool_result", "tool_use_id": "agent-2", "content": "beta"}]}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Both files read."}]}},
    ]) + "\n")
    for agent, call, path, body in (("h1", "agent-1", "a.txt", "alpha"), ("h2", "agent-2", "b.txt", "beta")):
        (helpers / f"agent-{agent}.jsonl").write_text("\n".join(json.dumps(d) for d in [
            {"type": "user", "isSidechain": True, "message": {"content": f"Read {path}"}},
            {"type": "assistant", "isSidechain": True, "message": {"content": [
                {"type": "tool_use", "id": f"read-{path}", "name": "Read", "input": {"file_path": path}}]}},
            {"type": "user", "isSidechain": True, "message": {"content": [
                {"type": "tool_result", "tool_use_id": f"read-{path}", "content": body}]}},
            {"type": "assistant", "isSidechain": True, "message": {"content": [{"type": "text", "text": body}]}},
        ]) + "\n")
        (helpers / f"agent-{agent}.meta.json").write_text(json.dumps({"toolUseId": call, "agentType": "helper"}))
    monkeypatch.setattr(importer, "ROOT", root)
    turn = local.chat(f"claude:{session}")["turns"][0]
    helpers_done = [s for s in turn["steps"] if s.get("name") == "Agent"]
    assert [s["id"] for s in helpers_done] == ["agent-1", "agent-2"]
    assert [s["out"] for s in helpers_done] == ["alpha", "beta"]
    assert [[(c["name"], c["input"]["file_path"], c["out"]) for c in s["steps"] if c["t"] == "tool"] for s in helpers_done] == [
        [("Read", "a.txt", "alpha")],
        [("Read", "b.txt", "beta")],
    ]
