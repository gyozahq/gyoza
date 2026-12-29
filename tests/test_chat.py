"""A chat run keeps every result the agent reports, so a later notice cannot wipe its tokens or status."""

import io
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from gyoza import chat, git, grok, lead, local, tickets, web
from gyoza.model_names import model_name


@pytest.mark.parametrize("mid, label", [
    ("claude-opus-5-6", "Claude Opus 5.6"), ("claude-sonnet-5-6", "Claude Sonnet 5.6"),
    ("claude-fable-5-2", "Claude Fable 5.2"), ("claude-haiku-5-5", "Claude Haiku 5.5"),
    ("claude-opus-5-5", "Claude Opus 5.5"), ("claude-sonnet-5-5", "Claude Sonnet 5.5"),
    ("claude-fable-5-1", "Claude Fable 5.1"), ("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
    ("claude-sonnet-5", "Claude Sonnet 5"), ("claude-opus-5", "Claude Opus 5"),
    ("claude-fable-5", "Claude Fable 5"), ("claude-opus-4-8", "Claude Opus 4.8"),
    ("claude-opus-4-7", "Claude Opus 4.7"), ("claude-opus-4-6", "Claude Opus 4.6"),
    ("gpt-6.3-astra", "GPT-6.3 Astra"), ("gpt-6.2-astra", "GPT-6.2 Astra"),
    ("gpt-6.2-sol", "GPT-6.2 Sol"), ("gpt-6.1-terra", "GPT-6.1 Terra"),
    ("gpt-6.1-sol", "GPT-6.1 Sol"), ("gpt-6-astra", "GPT-6 Astra"),
    ("gpt-6-sol", "GPT-6 Sol"), ("gpt-6-luna", "GPT-6 Luna"),
    ("gpt-5.6-luna", "GPT-5.6 Luna"), ("grok-4.6", "Grok 4.6"),
    ("grok-4.7", "Grok 4.7"), ("grok-4.5", "Grok 4.5"),
    ("glm-5p3-flash", "GLM 5.3 Flash"), ("glm-5.2", "GLM 5.2"),
    ("aws-bedrock-ergo-1-0", "AWS Bedrock Ergo 1.0"), ("deepseek-v41-flash-1017", "DeepSeek V4.1 Flash"),
])
def test_model_label(mid, label):
    assert model_name(mid) == label
    assert model_name(mid, mid, default=True) == "Default · " + label


def _ticket(tmp_path, monkeypatch):
    """A ticket in its own copy, with a stand-in `claude` on PATH."""
    repo, bins = tmp_path / "app", tmp_path / "bin"
    repo.mkdir()
    bins.mkdir()
    for args in (["init", "-qb", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    monkeypatch.setattr(chat, "LIMITS", tmp_path / "limits.json")
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})
    tickets.add(str(repo), "Fix the title")
    tickets.begin("APP-1")
    return bins


def _claude(bins, *events, code=0):
    lines = "\n".join(json.dumps(e) for e in events)
    (bins / "claude").write_text(f"#!/bin/sh\necho \"$ENABLE_TOOL_SEARCH\" > \"$0.search\"\ncat <<'END'\n{lines}\nEND\nexit {code}\n")
    (bins / "claude").chmod(0o755)


def _run():
    out = io.StringIO()
    tickets.run("APP-1", "claude", out=out)
    done = json.loads(out.getvalue().splitlines()[-1])
    return done, tickets.all_tickets()[0]["runs"][-1]


def test_tokens_time_and_cost_add_up_across_results(tmp_path, monkeypatch):
    bins = _ticket(tmp_path, monkeypatch)
    _claude(bins,
            {"type": "system", "subtype": "init", "session_id": "cl"},
            {"type": "result", "subtype": "success", "duration_ms": 1_000, "modelUsage": {"claude-opus-5-6": {}},
             "usage": {"input_tokens": 100_000, "output_tokens": 2_000}},
            {"type": "result", "subtype": "success", "duration_ms": 500, "modelUsage": {"claude-opus-5-6": {}},
             "usage": {"input_tokens": 50_000, "output_tokens": 1_000}})
    monkeypatch.setenv("ENABLE_TOOL_SEARCH", "false")
    folder = tickets.all_tickets()[0]["copy"]
    lead._reviewer("claude", folder, "Review")
    assert (bins / "claude.search").read_text().strip() == "false"
    done, run = _run()
    assert (bins / "claude.search").read_text().strip() == "false"
    assert done["tokens"]["in"] == 150_000 and done["tokens"]["out"] == 3_000
    assert done["ms"] == 1_500 and done["value_usd"] == 0.66
    assert run["in"] == 150_000 and run["out"] == 3_000 and run["ms"] == 1_500

    # An unattended run leaves a report on its ticket and in its push notice: commands, files, network, cost, refusals.
    _claude(bins,
            {"type": "system", "subtype": "init", "session_id": "cl"},
            {"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "curl -s https://example.org"}},
                {"type": "tool_use", "id": "w1", "name": "Write", "input": {"file_path": "notes.md"}}]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "b1", "is_error": True, "content": "Permission to use Bash was denied"}]}},
            {"type": "result", "subtype": "success", "duration_ms": 100, "modelUsage": {"claude-opus-5-6": {}},
             "usage": {"input_tokens": 1_000, "output_tokens": 100}})
    stub = (bins / "claude").read_text()
    (bins / "claude").write_text(stub.replace("cat <<", "echo hi > notes.md\ncat <<", 1))
    (tmp_path / "gitconfig").write_text("[user]\n\tname = t\n\temail = t@t\n")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(tmp_path / "gitconfig"))
    _run()
    from gyoza import push, report

    got = tickets.all_tickets()[0]["report"]
    assert got["commands"] == ["curl -s https://example.org"] and got["files"] == ["notes.md"] and got["network"] == ["curl"]
    assert got["tools"] == {"Bash": 1, "Write": 1} and got["refused"] == ["Bash: Permission to use Bash was denied"]
    assert got["ok"] and got["agent"] == "claude" and got["cost"] == 0.006
    line = report.line(got)
    assert line == "Ran 1 command, changed 1 file, used curl, cost $0.01. Refused 1 time: Bash: Permission to use Bash was denied"
    notice, = push._reports([], tickets.all_tickets(), got["at"])
    assert notice["title"] == "APP-1 run finished" and notice["body"].startswith("Fix the title: Ran 1 command")

    # Usage arrives while a reply runs: a repeated message replaces its counts, and the split stays whole.
    _claude(bins,
            {"type": "system", "subtype": "init", "session_id": "live"},
            {"type": "assistant", "message": {"id": "m1", "model": "claude-sonnet-4-5", "usage": {
                "input_tokens": 80, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 100, "output_tokens": 5}}},
            {"type": "assistant", "message": {"id": "m1", "model": "claude-sonnet-4-5", "usage": {
                "input_tokens": 80, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 100, "output_tokens": 12}}},
            {"type": "result", "subtype": "success", "duration_ms": 100, "modelUsage": {"claude-sonnet-4-5": {}},
             "usage": {"input_tokens": 80, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 100, "output_tokens": 12}})
    out = io.StringIO()
    assert chat.send("claude", folder, "go", out=out, ticket=False) == 0
    events = [json.loads(line) for line in out.getvalue().splitlines()]
    usage = [e["tokens"] for e in events if e["t"] == "usage"]
    assert len(usage) == 2 and usage[0]["out"] == 5 and usage[1]["out"] == 12
    assert usage[1]["in"] == 200 and usage[1]["input"] == 80 and usage[1]["cache_write"] == 20 and usage[1]["cached"] == 100
    assert usage[1]["context"] == 200 and usage[1]["window"] == 200_000 and usage[1]["model"] == "claude-sonnet-4-5"
    assert usage[1]["by_model"]["claude-sonnet-4-5"]["output"] == 12
    done = events[-1]
    assert done["ok"] and done["tokens"]["out"] == 12 and done["tokens"]["context"] == 200


    # Example lines based on xAI's headless guide, not a recording of a live subscription.
    monkeypatch.setattr(grok, "ROOT", tmp_path / "grok")
    monkeypatch.setenv("PATH", str(bins))
    assert [p["tool"] for p in chat.models()] == ["claude", "codex", "grok"]
    catalog = [{"value": "default", "resolvedModel": "claude-opus-9"},
               {"value": "opus", "resolvedModel": "claude-opus-9", "supportedEffortLevels": ["high"]},
               {"value": "sonnet", "resolvedModel": "claude-sonnet-9"},
               {"value": "haiku", "resolvedModel": "claude-haiku-9", "overflow": True}]
    response = json.dumps({"type": "control_response", "response": {"response": {"models": catalog}}})
    (bins / "claude").write_text(f"#!/bin/sh\nread line; echo '{response}'\n")
    (bins / "claude").chmod(0o755)
    (bins / "codex").write_text("""#!/bin/sh
if [ "$1" = login ]; then echo 'Logged in'; exit 0; fi
echo '{"models":[{"slug":"gpt-8","visibility":"list"},{"slug":"gpt-7","display_name":"Default","visibility":"list",
"supported_reasoning_levels":[{"effort":"low"}]},{"slug":"hidden","visibility":"hide"},
{"slug":"codex-main","visibility":"list"},{"slug":"default","visibility":"list"}]}'
""")
    (bins / "codex").chmod(0o755)
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "config.toml").write_text('model = "gpt-7"')
    claude, codex, _ = chat.models()
    assert [m["id"] for m in claude["models"]] == ["claude-opus-9", "claude-sonnet-9", "claude-haiku-9"]
    assert [m["name"] for m in claude["models"]] == ["Default · Claude Opus 9", "Claude Sonnet 9", "Claude Haiku 9"]
    assert [m["efforts"] for m in claude["models"]] == [["high"], [], []]
    assert not claude["efforts"] and claude["models"][0]["aliases"] == ["default", "opus"]
    assert [m["id"] for m in codex["models"][:2]] == ["gpt-7", "gpt-8"]
    assert [m["name"] for m in codex["models"][:2]] == ["Default · GPT-7", "GPT-8"]
    assert not {"codex-main", "default", "hidden"}.intersection(m["id"] for m in codex["models"])
    for plan, mid in [(claude, "claude-opus-9"), (codex, "gpt-7")]:
        selected = plan["models"][0]
        args = chat.command(plan["tool"], str(tmp_path), "Hi", model=selected["id"], effort=selected["efforts"][0])
        if plan is claude:
            assert args[args.index("--model") + 1] == mid and args[args.index("--effort") + 1] == "high"
        else:
            assert args[args.index("-m") + 1] == mid and "model_reasoning_effort=low" in args
    example = Path(__file__).parent / "examples/grok.streaming-json.jsonl"
    exe = bins / "grok"
    exe.write_text(f"""#!/bin/sh
if [ "$1" = models ]; then echo grok-example; exit 0; fi
printf '%s\\n' "$@" > "{bins}/args"
cat "{example}"
""")
    exe.chmod(0o755)
    assert chat.models()[-1]["signed_in"] and chat.models()[-1]["tool"] == "grok"
    ready = exe.read_text()
    exe.write_text(ready.replace("echo grok-example;", "echo 'Default model: grok-4.6\nAvailable models:\n * grok-4.6 (default)\n   grok-4.5';"))
    assert [m["id"] for m in chat.models()[-1]["models"]] == ["grok-4.6", "grok-4.5"]
    assert [m["name"] for m in chat.models()[-1]["models"]] == ["Default · Grok 4.6", "Grok 4.5"]
    exe.write_text(ready.replace("echo grok-example;", "echo 'Default model: grok-4.7\nAvailable models:\n  - default\n  * grok-4.7 (default)\n  - grok-4.6\n  - gpt-6.2-sol\n  - grok-4.5';"))
    listing = chat.models()[-1]["models"]
    assert [m["id"] for m in listing] == ["grok-4.7", "grok-4.6", "grok-4.5", "gpt-6.2-sol"]
    assert listing[0]["name"] == "Default · Grok 4.7" and not any(m["efforts"] for m in listing)
    exe.write_text(ready.replace("echo grok-example;", "echo You are not authenticated.;"))
    assert not chat.models()[-1]["signed_in"]
    exe.write_text(ready)
    monkeypatch.setenv("PATH", f"{bins}:/bin:/usr/bin")
    monkeypatch.setenv("XAI_API_KEY", "example-secret")
    for access, profile in [("plan", "read-only"), ("edit", "workspace"), ("full", "off")]:
        out = io.StringIO()
        assert tickets.run("APP-1", "grok", access, "grok-example", out, say="Check it") == 0
        args = (bins / "args").read_text().splitlines()
        assert args[0] == "-p" and args[args.index("--output-format") + 1] == "streaming-json"
        assert args[args.index("--sandbox") + 1] == profile
        assert ("--always-approve" in args) == (access == "full")
        assert args[args.index("--model") + 1] == "grok-example" and "example-secret" not in args
        assert ("--resume" in args) == (access != "plan")
        events = [json.loads(line) for line in out.getvalue().splitlines()]
        assert [e["t"] for e in events] == ["tool", "output", "text", "session", "done"]
        assert events[2]["text"] == "Updated the title."
        done = events[-1]
        assert done["ok"] and done["tokens"]["in"] == 14 and done["tokens"]["out"] == 2
    t = tickets.all_tickets()[0]
    assert t["agent"] == "grok" and t["session"] == "example-1" and t["runs"][-1]["resumed"]
    assert tickets.model_for(t, "codex") == "" and tickets.model_for({"model": "gpt-example"}, "grok") == ""
    turns = local.chat(t["chat"])["turns"]
    assert len(turns) == 3 and turns[-1]["steps"][0]["out"] == "Title"
    assert tickets._last_reply(t) == "Updated the title."

    # Wake that same thread, without starting another ticket run.
    from gyoza import ci, cli

    monkeypatch.setattr(local, "MARKS", tmp_path / "threads.json")
    monkeypatch.setattr(ci.pulls, "_repo", lambda cwd: "example/app")
    runs = []

    def github(repo, path="", **kwargs):
        assert repo == "example/app"
        if not path:
            return {"default_branch": "main"}
        if path.startswith("/actions/runs?branch=main&"):
            return {"workflow_runs": runs}
        if "/jobs?" in path:
            return {"jobs": [{"id": 7, "name": "linux", "conclusion": "failure"}]}
        assert path == "/actions/jobs/7/logs"
        return "test_title: AssertionError"

    monkeypatch.setattr(ci, "api", github)
    assert cli.main(["ci", "on", t["chat"]]) == 0
    assert local.chat(t["chat"])["watching"] == "Watching: CI on main"
    run = {"head_branch": "main", "head_repository": {"full_name": "example/app"}, "workflow_id": 42,
           "name": "tests", "updated_at": "2099-01-01T00:00:00Z", "html_url": "https://example.org/run",
           "head_sha": "abc123", "run_attempt": 1, "conclusion": "failure"}
    runs.extend([dict(run, id=1, head_branch="topic"), dict(run, id=2), dict(run, id=3)])
    assert cli.main(["ci", "poll"]) == cli.main(["ci", "poll"]) == 0
    args = (bins / "args").read_text()
    assert all(x in args for x in ("--resume", "example-1", "read-only", "linux", "test_title", "abc123"))
    assert len(local.chat(t["chat"])["turns"]) == 4
    runs.extend([dict(run, id=4, conclusion="success"), dict(run, id=5)])
    assert cli.main(["ci", "poll"]) == 0
    assert len(local.chat(t["chat"])["turns"]) == 5
    assert cli.main(["ci", "off", t["chat"]]) == 0
    assert "watching" not in local.chat(t["chat"])
    assert tickets.all_tickets()[0]["runs"] == t["runs"]


def test_a_limit_stays_on_the_run_after_a_later_success_result(tmp_path, monkeypatch):
    bins = _ticket(tmp_path, monkeypatch)
    text = "You've hit your 5-hour limit · resets 5:30am (Asia/Calcutta)"
    _claude(bins,
            {"type": "system", "subtype": "init", "session_id": "cl"},
            {"type": "result", "subtype": "success", "duration_ms": 800_000, "total_cost_usd": 0.20,
             "usage": {"input_tokens": 12, "output_tokens": 4}},
            {"type": "result", "subtype": "success", "is_error": True, "result": text, "duration_ms": 20,
             "usage": {"input_tokens": 0, "output_tokens": 0}},
            {"type": "result", "subtype": "success", "duration_ms": 15, "total_cost_usd": 0,
             "usage": {"input_tokens": 0, "output_tokens": 0}},
            code=1)
    done, run = _run()
    assert not done["ok"] and done["limit"].startswith("Claude: limit reached")
    assert done["tokens"]["in"] == 12 and done["tokens"]["out"] == 4 and done["ms"] == 800_035
    assert run["failed"] and run["limit"] and run["in"] == 12 and run["out"] == 4

    # The limit is that account's own: it ends when another one signs in, and holds when it can't be told.
    who = {"orgId": "o", "email": "first"}
    _claude(bins, who)
    first = chat._account("claude")
    with monkeypatch.context() as m:
        m.setattr(chat, "_saved_limits", lambda: {"claude": {"resets": 0, "text": "", "account": first}})
        assert first and "claude" in chat.limits()
        _claude(bins, {**who, "email": "second"})
        assert "claude" not in chat.limits()
        _claude(bins, {})
        assert "claude" in chat.limits()


    # Codex can fail without turn.completed. A resumed run only owns the increase in totals.
    monkeypatch.setattr(chat.importer, "CODEX_ROOT", tmp_path / "sessions")
    path = chat.importer.CODEX_ROOT / "2026/01/01/rollout-abc.jsonl"
    path.parent.mkdir(parents=True)

    def count(n):
        total = {"input_tokens": n * 100, "cached_input_tokens": n * 60, "output_tokens": n * 3}
        return json.dumps({"type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": total}}})

    exe = bins / "codex"
    exe.touch(mode=0o755)
    for resume, n, message in [("", 2, "Usage limit reached"), ("abc", 4, "disconnected")]:
        exe.write_text(f"""#!/bin/sh
echo '{{"type":"thread.started","thread_id":"abc"}}'
echo '{count(n)}' >> "{path}"
echo '{count(n)}' >> "{path}"
echo '{{"type":"turn.failed","error":{{"message":"{message}"}}}}'
exit 1
""")
        out = io.StringIO()
        assert chat.send("codex", tickets.all_tickets()[0]["copy"], "go", resume, out=out) == 1
        done = json.loads(out.getvalue().splitlines()[-1])
        run = tickets.all_tickets()[0]["runs"][-1]
        assert run["failed"] and run["limit"] == (not resume)
        assert done["tokens"] == {"in": 200, "cached": 120, "out": 6}
        assert (run["in"], run["cached"], run["out"]) == (200, 120, 6)

    # Example error on the Grok Build stream.
    exe = bins / "grok"
    exe.write_text("""#!/bin/sh
echo '{"type":"error","message":"Usage limit reached"}'
exit 1
""")
    exe.chmod(0o755)
    out = io.StringIO()
    assert chat.send("grok", str(tmp_path), "Hi", out=out) == 1
    assert not json.loads(out.getvalue().splitlines()[-1])["ok"] and "grok" in chat.limits()


def test_the_box_on_every_page_has_only_the_apps_own_tools(tmp_path, monkeypatch):
    import asyncio

    from gyoza import ask, tickets

    call = chat.command("claude", str(tmp_path), "They are looking at: Home", asked=True)
    assert call[call.index("--tools") + 1] == "" and "--strict-mcp-config" in call
    assert "shell_tool" in chat.command("codex", str(tmp_path), "x", asked=True)

    old = {"id": "APP-1", "status": "todo", "project": "/app", "title": "Fix login", "body": "", "updated": 1}  # saved before notes
    monkeypatch.setattr(tickets, "all_tickets", lambda project="": [old])
    say = lambda name, **kw: str(asyncio.run(ask.server().call_tool(name, kw)))  # noqa: E731
    assert "APP-1" in say("find_tickets", words="login")
    assert "No ticket" in say("run_ticket", id="APP-2")


def test_fork_builds_the_claude_and_codex_commands():
    claude = chat.command("claude", "/app", "try the other way", resume="orig", fork=True)
    assert claude[claude.index("--resume") + 1] == "orig" and "--fork-session" in claude
    assert "--fork-session" not in chat.command("claude", "/app", "keep going", resume="orig")
    codex = chat.command("codex", "/app", "try the other way", resume="orig", fork=True)
    assert codex[codex.index("fork") + 1] == "orig" and "resume" not in codex
    assert chat.command("codex", "/app", "keep going", resume="orig")[-3:-1] == ["resume", "orig"]


def test_fork_leaves_the_original_thread_untouched(tmp_path, monkeypatch):
    from knowledge_factory import importer

    folder, bins, root = tmp_path / "app", tmp_path / "bin", tmp_path / "claude"
    folder.mkdir()
    bins.mkdir()
    original = root / "-app" / "orig.jsonl"
    original.parent.mkdir(parents=True)
    original.write_text(json.dumps({"type": "user", "cwd": str(folder), "message": {"content": "first try"}}) + "\n")
    before = original.read_text()
    (bins / "claude").write_text(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\n"
        f"mkdir -p '{root}/-app'\n"
        f"printf '%s\\n' '{{\"type\":\"user\",\"cwd\":\"{folder}\",\"message\":{{\"content\":\"first try\"}}}}' "
        f"'{{\"type\":\"user\",\"cwd\":\"{folder}\",\"message\":{{\"content\":\"try the other way\"}}}}' > '{root}/-app/forked.jsonl'\n"
        "echo '{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"forked\"}'\n"
        "echo '{\"type\":\"result\",\"subtype\":\"success\",\"duration_ms\":1,\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}'\n")
    (bins / "claude").chmod(0o755)
    monkeypatch.setattr(importer, "ROOT", root)
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})
    out = io.StringIO()
    assert chat.send("claude", str(folder), "try the other way", "orig", out=out, ticket=False, fork=True) == 0
    args = (bins / "claude.args").read_text().splitlines()
    assert "--resume" in args and args[args.index("--resume") + 1] == "orig" and "--fork-session" in args
    assert original.read_text() == before
    done = json.loads(out.getvalue().splitlines()[-1])
    assert done["chat"].endswith("forked.jsonl") and Path(done["chat"].partition(":")[2]).is_file()

    # Drive both CLI wire formats through real pipes. Each stand-in waits for the
    # window before it writes, so a denial or Stop can be checked on disk.
    import sys

    agent = r'''#!/usr/bin/env python3
import json, signal, sys, time
from pathlib import Path

signal.alarm(10)
claude = sys.argv[0].endswith("claude")
def emit(**d):
    print(json.dumps(d), flush=True)
def read():
    return json.loads(input())
def request(n, name, data):
    if claude:
        emit(type="control_request", request_id=str(n), request=dict(subtype="can_use_tool", tool_name=name, input=data))
        if n == 6:
            assert read()["message"]["content"] == "leave blue.txt alone"
        response = read()["response"]
        assert response["request_id"] == str(n)
        answer = response["response"]
        return answer.get("updatedInput") if answer["behavior"] == "allow" else None
    if name == "Edit":
        change = {"path":"blue.txt", "kind":{"type":"update"}, "diff":"@@ -1 +1 @@\n-chosen\n+new"}
        emit(method="item/started", params={"item":{"type":"fileChange","id":str(n),"changes":[change]}})
        kind = "fileChange/requestApproval"
    else:
        kind = "tool/requestUserInput" if name == "AskUserQuestion" else "commandExecution/requestApproval"
    emit(method="item/" + kind, id=n, params=dict(itemId=str(n), **data))
    reply = read()
    assert reply["id"] == n
    result = reply["result"]
    return result if result.get("decision") != "decline" else None

if claude:
    assert "--include-partial-messages" in sys.argv and "--permission-prompt-tool" in sys.argv
    assert sys.argv[sys.argv.index("--model")+1] == "claude-sonnet-9"
    assert sys.argv[sys.argv.index("--effort")+1] == "low"
    assert sys.argv[sys.argv.index("--resume-session-at")+1] == "previous"
    assert read()["message"]["content"] == "try again"
    emit(type="system", subtype="init", session_id="fork")
else:
    emit(id=read()["id"], result={})
    assert read()["method"] == "initialized"
    start = read()
    assert start["method"] == "thread/fork" and start["params"]["lastTurnId"] == "previous"
    assert start["params"]["approvalsReviewer"] == "user"
    assert start["params"]["model"] == "gpt-7" and "model_reasoning_effort=low" in sys.argv
    emit(id=start["id"], result={"thread":{"id":"fork"}, "model":"gpt-7-reported"})
    turn = read()
    assert turn["params"]["input"][0]["text"] == "try again"
    emit(id=turn["id"], result={"turn":{"id":"now"}})
answer = request(1, "AskUserQuestion", {"questions":[{"question":"Name?", "options":[{"label":"blue.txt"},{"label":"red.txt"}]}]})
name = answer["answers"]["Name?"]
Path(name if claude else name["answers"][0]).write_text("chosen")
for i in range(2, 6):
    if request(i, "Bash", {"command":"echo ok >> allowed"}):
        with open("allowed","a") as f:
            f.write("ok\n")
    if i == 2:
        assert not Path("allowed").exists()
assert not request(6, "Edit", {"file_path":"blue.txt","old_string":"chosen","new_string":"new"})
if claude:
    emit(type="stream_event", event={"delta":{"type":"text_delta","text":"Working"}})
    words = read()["message"]["content"]
else:
    prompt = dict(type="agentMessage", id="colour", delivery="async", text="Colour?",
                  questions=[{"title":"Colour?", "options":["Red","Blue"]}])
    emit(method="item/completed", params={"item":prompt})
    emit(method="item/started", params={"item":{"type":"sleep","id":"pause","durationMs":3600000}})
    reply = read()
    assert reply["method"] == "turn/steer" and reply["params"]["expectedTurnId"] == "now"
    assert reply["params"]["input"] == [{"type":"text","text":"Blue"}]
    emit(id=reply["id"], result={})
    emit(method="item/agentMessage/delta", params={"delta":"Working"})
    steer = read()
    assert steer["method"] == "turn/steer" and steer["params"]["expectedTurnId"] == "now"
    words = steer["params"]["input"][0]["text"]
    emit(id=steer["id"], result={})
assert words == "write it in b.txt instead"
time.sleep(.2)
if claude:
    emit(type="assistant", message={"content":[{"type":"text","text":"Working now"}]})
    emit(type="result", subtype="success", result="Working now", usage={"output_tokens":2})
    time.sleep(.05)
    emit(type="assistant", message={"content":[{"type":"text","text":"SWITCHED"}]})
    emit(type="result", subtype="success", result="SWITCHED", usage={"output_tokens":1})
    # The correction during Edit was already absorbed. No third result.
    assert sys.stdin.readline() == ""
else:
    emit(method="item/completed", params={"item":{"type":"agentMessage","text":"Working now"}})
    emit(method="thread/tokenUsage/updated", params={"threadId":"fork", "tokenUsage":{
        "last":{"inputTokens":100,"cachedInputTokens":40,"outputTokens":5},
        "total":{"inputTokens":100,"cachedInputTokens":40,"outputTokens":5},"modelContextWindow":200000}})
    emit(method="turn/completed", params={"turn":{"status":"completed"}})
Path("b.txt").write_text("steered")
'''
    for tool in ("claude", "codex"):
        exe = bins / tool
        exe.write_text(agent)
        exe.chmod(0o755)
        scratch = folder / tool
        scratch.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=scratch, check=True)
        env = {**os.environ, "HOME": str(scratch), "PYTHONPATH": str(Path(chat.__file__).parents[1])}
        driver = """import os, sys
from gyoza import chat, live
live.FOLLOW_UP_SECONDS = .5
chat._env = lambda: dict(os.environ, PATH=sys.argv[1]+os.pathsep+os.environ["PATH"])
model = "claude-sonnet-9" if sys.argv[2] == "claude" else "gpt-7"
sys.exit(chat.send(sys.argv[2], os.getcwd(), 'try again', 'orig', access='ask', fork=True, through='previous', ticket=False, model=model, effort="low"))
"""
        for stop in (True, False):
            p = subprocess.Popen([sys.executable, "-c", driver, str(bins), tool], env=env, cwd=scratch,
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            decisions = iter(["deny", "once", "thread", "deny"])
            events = []
            try:
                for line in p.stdout:
                    e = json.loads(line)
                    events.append(e["t"])
                    if e["t"] == "question" and e["questions"][0]["text"] == "Colour?":
                        q = e["questions"][0]
                        assert q["options"] == [{"label":"Red"}, {"label":"Blue"}]
                        print(json.dumps({"id": e["id"], "answers": {q["id"]: "Blue"}}), file=p.stdin, flush=True)
                    elif e["t"] == "question":
                        assert e["questions"][0]["options"][0]["label"] == "blue.txt"
                        print(json.dumps({"id": e["id"], "answers": {"Name?": "blue.txt"}}), file=p.stdin, flush=True)
                    if e["t"] == "approval":
                        if e["id"] == "6":
                            assert "blue.txt" in e["text"] and "-chosen\n+new" in e["text"]
                            if tool == "claude":
                                print(json.dumps({"steer": "leave blue.txt alone"}), file=p.stdin, flush=True)
                        else:
                            assert "echo ok" in e["text"]
                        if stop:
                            p.terminate()
                            break
                        print(json.dumps({"id": e["id"], "decision": next(decisions)}), file=p.stdin, flush=True)
                    if e["t"] == "delta":
                        print(json.dumps({"steer": "write it in b.txt instead"}), file=p.stdin, flush=True)
                    if e["t"] == "text":
                        last_text = e["text"]
                code = p.wait(timeout=5)
            finally:
                if p.poll() is None:
                    p.kill()
            assert (scratch / "blue.txt").read_text() == "chosen"
            if stop:
                assert code != 0 and not (scratch / "allowed").exists()
            else:
                if tool == "claude":
                    expected = ["session", "question", "resolved"]
                    for _ in range(3):
                        expected += ["approval", "resolved"]
                    expected += ["approval", "steered", "resolved", "delta", "steered", "text", "text"]
                    assert last_text == "SWITCHED" and e["tokens"]["out"] == 3
                else:
                    expected = ["session", "question", "resolved"]
                    for _ in range(4):
                        expected += ["approval", "resolved"]
                    expected += ["question", "resolved", "steered", "delta", "steered", "text", "usage"]
                    assert e["tokens"]["context"] == 100 and e["tokens"]["window"] == 200_000 and e["tokens"]["out"] == 5
                    assert e["tokens"]["model"] == "gpt-7-reported"
                assert code == 0 and events == expected + ["done"]
                assert (scratch / "allowed").read_text() == "ok\nok\nok\n"
                assert (scratch / "b.txt").read_text() == "steered"




def test_background_tasks_finish_and_the_follow_up_reaches_live_threads(tmp_path):
    exe = tmp_path / "claude"
    exe.write_text(f"""#!{sys.executable}
import json, select, sys, time
from pathlib import Path
def emit(**event):
    print(json.dumps(event), flush=True)
def reply(text):
    emit(type="assistant", message={{"content": [{{"type": "text", "text": text}}]}})
    emit(type="result", subtype="success", usage={{"output_tokens": 1}})
live = "--input-format" in sys.argv
if live:
    assert json.loads(input())["message"]["content"] == "run it"
emit(type="system", subtype="init", session_id="test")
emit(type="system", subtype="task_started", task_id="job", task_type="local_bash")
reply("Started it.")
if live:
    assert not select.select([sys.stdin], [], [], 2.2)[0], "stdin closed during background work"
else:
    time.sleep(2.2)
Path("finished").touch()
emit(type="system", subtype="task_notification", task_id="job", status="completed")
emit(type="system", subtype="background_tasks_changed", tasks=[])
reply("It finished.")
""")
    exe.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
           "PYTHONPATH": str(Path(chat.__file__).parents[1])}
    driver = """import os, sys
from gyoza import chat, live
live.FOLLOW_UP_SECONDS = .25
chat._env = lambda: dict(os.environ)
sys.exit(chat.send("claude", os.getcwd(), "run it", ticket=False, interactive=sys.argv[1] == "live"))
"""
    for mode in ("oneshot", "live"):
        folder = tmp_path / mode
        folder.mkdir()
        with subprocess.Popen([sys.executable, "-c", driver, mode], cwd=folder, env=env, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
            try:
                assert p.wait(timeout=10) == 0
                events = [json.loads(line) for line in p.stdout]
            finally:
                if p.poll() is None:
                    p.kill()
        assert (folder / "finished").is_file()
        assert [e["text"] for e in events if e["t"] == "text"] == ["Started it.", "It finished."]
        assert events[-1]["t"] == "done" and events[-1]["tokens"]["out"] == 2


def test_person_threads_keep_tools_and_browser_choice(tmp_path, monkeypatch, capsys):
    folder = str(tmp_path)
    plain = chat.command("claude", folder, "open the page")
    assert "--chrome" not in plain and "--no-chrome" not in plain
    assert "--permission-mode" not in plain
    assert "--strict-mcp-config" not in plain and "--setting-sources" not in plain
    inherited = chat.command("claude", folder, "go on", resume="one", access="inherit", interactive=True, browser="on")
    assert "--permission-mode" not in inherited and "--chrome" in inherited
    unattended = chat.command("claude", folder, "go on", unattended=True)
    assert unattended[unattended.index("--permission-mode") + 1] == "acceptEdits"

    on = chat.command("claude", folder, "open the page", access="edit", browser="on")
    assert "--chrome" in on and "--no-chrome" not in on
    assert on[on.index("--permission-mode") + 1] == "auto"
    off = chat.command("claude", folder, "open the page", access="full", browser="off")
    assert "--no-chrome" in off and "--chrome" not in off
    assert off[off.index("--permission-mode") + 1] == "bypassPermissions"
    plan = chat.command("claude", folder, "plan", access="plan", browser="on")
    assert plan[plan.index("--permission-mode") + 1] == "plan" and "--chrome" in plan

    # Leads keep only Gyoza's own tools and no Chrome.
    lead = chat.command("claude", folder, "status", asked=True)
    assert "--no-chrome" in lead and "--strict-mcp-config" in lead
    assert lead[lead.index("--tools") + 1] == ""

    # Report runs stay restricted on both tools.
    report = chat.command("claude", folder, "check CI", access="plan", report=True)
    assert "--no-chrome" in report and "--chrome" not in report
    assert report[report.index("--permission-mode") + 1] == "plan"
    assert report[report.index("--tools") + 1] == "" and "--setting-sources" in report
    codex = chat.command("codex", folder, "check CI", access="plan", report=True)
    assert "--ignore-user-config" in codex and "shell_tool" in codex and "multi_agent" in codex
    codex_plain = chat.command("codex", folder, "hi")
    assert "--ignore-user-config" not in codex_plain and "shell_tool" not in codex_plain

    # Reviewer look: only pages on this computer open, in desktop or phone size, and the tool is given to reviewers.
    import asyncio
    import base64
    from types import SimpleNamespace

    from gyoza import cli, look

    pages = []
    shot = b"\x89PNG\r\n\x1a\nfake"

    class FakePage:
        def __init__(self, profile):
            pages.append(self)
            self.profile, self.calls, self.errors, self.ended = profile, [], [], False
            self.process = SimpleNamespace(terminate=lambda: setattr(self, "ended", True), wait=lambda timeout: 0)

        def ask(self, method, seconds=30, **params):
            self.calls.append((method, params))
            if method == "Runtime.evaluate":
                return {"result": {"value": "Page title"}}
            if method == "Page.captureScreenshot":
                return {"data": base64.b64encode(shot).decode()}
            return {}

        def read(self, seconds, wanted=0):
            return {}

    monkeypatch.setattr(look, "_Page", FakePage)
    picture = tmp_path / "shot.png"
    got = look.look("http://127.0.0.1:3000", str(picture), "document.title", "phone", wait=0)
    assert got == {"result": "Page title", "errors": [], "picture": str(picture.resolve())}
    assert picture.read_bytes() == shot and pages[0].ended
    metrics = dict(pages[0].calls)["Emulation.setDeviceMetricsOverride"]
    assert (metrics["width"], metrics["height"], metrics["mobile"]) == (390, 844, True)
    for url in ("https://example.com", "http://192.168.1.5:3000", "file:///etc/passwd"):
        with pytest.raises(SystemExit, match="running on this computer"):
            look.look(url, str(picture))

    claude_flags = look.flags("claude")
    assert claude_flags[claude_flags.index("--allowedTools") + 1] == "mcp__gyoza-look"
    servers = json.loads(claude_flags[claude_flags.index("--mcp-config") + 1])["mcpServers"]
    assert servers["gyoza-look"]["args"] == ["-P", "-m", "gyoza.cli", "look-tools"]
    assert "mcp_servers.gyoza-look.command=" in " ".join(look.flags("codex"))
    with monkeypatch.context() as m:
        m.setattr(look, "BROWSERS", [])
        m.setattr(look.shutil, "which", lambda name: "/usr/bin/chromium" if name == "chromium" else None)
        assert look.browser() == "/usr/bin/chromium"
        m.setattr(look.shutil, "which", lambda name: None)
        with pytest.raises(SystemExit, match="No Chrome"):
            look.browser()

    monkeypatch.setattr(look, "PICTURES", tmp_path / "proof")
    saved = {"result": "ok", "errors": [], "picture": str(picture.resolve())}
    monkeypatch.setattr(look, "look", lambda url, picture, script="", size="desktop": saved)
    capsys.readouterr()
    assert cli.main(["look", "http://localhost:3000", str(picture), "--script", "1+1", "--size", "phone"]) == 0
    assert json.loads(capsys.readouterr().out) == saved
    called = asyncio.run(look.server().call_tool("look_at_page", {"url": "http://localhost:3000", "script": "1+1"}))
    assert called.content[0].text == json.dumps(saved) and called.content[1].type == "image"


def test_a_permission_prompt_reaches_needs_you_and_can_be_answered_away(tmp_path, monkeypatch):
    import threading
    import urllib.error
    import urllib.request

    from gyoza import devices, live, push, web

    folder, bins = tmp_path / "app", tmp_path / "bin"
    folder.mkdir()
    bins.mkdir()
    claude = bins / "claude"
    claude.write_text(r'''#!/usr/bin/env python3
import json, sys
def emit(d): print(json.dumps(d), flush=True)
first = json.loads(sys.stdin.readline())
assert first["type"] == "user"
emit({"type": "control_request", "request_id": "r0", "request": {
    "subtype": "can_use_tool", "tool_name": "Bash", "input": {"command": "ls"}}})
early = json.loads(sys.stdin.readline())
assert early["response"]["response"]["behavior"] == "deny", early
emit({"type": "system", "subtype": "init", "session_id": "prompt-session"})
emit({"type": "control_request", "request_id": "r1", "request": {
    "subtype": "can_use_tool", "tool_name": "mcp__github__search", "input": {"query": "hi"}}})
answer = json.loads(sys.stdin.readline())
assert answer["type"] == "control_response"
assert answer["response"]["response"]["behavior"] == "allow", answer
emit({"type": "assistant", "message": {"content": [{"type": "text", "text": "Found it."}]}})
emit({"type": "result", "subtype": "success", "result": "Found it.", "usage": {"input_tokens": 1, "output_tokens": 1}})
''')
    claude.chmod(0o755)
    code = """import os, sys
from gyoza import chat
chat._env = lambda: dict(os.environ, PATH=sys.argv[1] + os.pathsep + os.environ["PATH"])
sys.exit(chat.send("claude", sys.argv[2], "search", access="edit", ticket=False, interactive=True))
"""
    env = {**os.environ, "PYTHONPATH": str(Path(chat.__file__).parents[1])}
    p = subprocess.Popen([sys.executable, "-c", code, str(bins), str(folder)], env=env, cwd=folder,
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        event = None
        for line in p.stdout:
            e = json.loads(line)
            if e["t"] == "approval":
                event = e
                break
        assert event and event["name"] == "mcp__github__search"
        prompt = next((x for x in live.pending() if x["folder"] == str(folder)), None)
        assert prompt and prompt["t"] == "approval" and prompt["name"] == "mcp__github__search"
        needs = [x for x in push.needs() if x["key"] == f"prompt:{prompt['token']}"]
        assert needs and needs[0]["title"] == "A thread needs permission"
        # The push opens this request's card and carries what its Allow and Deny buttons send.
        assert needs[0]["url"] == f"/#/needs?prompt={prompt['token']}"
        assert needs[0]["prompt"] == {"folder": str(folder), "token": prompt["token"], "id": prompt["id"]}

        # A paired phone answers through the device server, with the same command and checks as Needs you.
        monkeypatch.setattr(devices, "FILE", tmp_path / "devices.json")
        monkeypatch.setattr(devices, "keep", lambda: None)
        monkeypatch.setattr(devices, "address", lambda: "127.0.0.1")
        monkeypatch.setattr(web, "screens", lambda: tmp_path)
        monkeypatch.setattr(devices, "tailnet", lambda: ())
        monkeypatch.setenv("PYTHONPATH", env["PYTHONPATH"])
        server = devices.Server(("127.0.0.1", 0), None)
        port = server.server_port
        monkeypatch.setattr(devices, "PORT", port)
        server.RequestHandlerClass = web.handler(devices.known, web.local_network(port), device=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()

        def post(path, body, key):
            ask = urllib.request.Request(f"http://127.0.0.1:{port}{path}", json.dumps(body).encode(), {"X-Gyoza-Token": key})
            try:
                with urllib.request.urlopen(ask) as r:
                    return r.status, r.read().decode()
            except urllib.error.HTTPError as e:
                return e.code, e.read().decode()

        devices.turn(True)
        phone = post("/pair", [devices.code()["url"].split("#")[1], "iPhone"], "pair")[1]
        sent = needs[0]["prompt"]
        allow = {"args": ["tickets", "reply", sent["folder"]], "input": json.dumps({"token": sent["token"], "id": sent["id"], "decision": "once"})}
        assert post("/api", allow, "wrong")[0] == 403
        assert post("/api", {"args": ["devices"]}, phone) == (403, "Do this on your Mac.")
        assert post("/api", allow, phone)[0] == 200
        server.shutdown()
        rest = [json.loads(line) for line in p.stdout]
        assert any(e["t"] == "resolved" and e["id"] == "r1" for e in rest)
        assert p.wait(timeout=10) == 0
        assert rest and rest[-1]["t"] == "done"
        assert not [x for x in live.pending() if x["folder"] == str(folder)]
    finally:
        if p.poll() is None:
            p.kill()


def test_handover_gives_another_tool_the_summary_and_links_both_threads(tmp_path, monkeypatch, capsys):
    """A thread handed to the other tool: the new thread opens with the summary and the changed
    files, and each thread's mark points at the other."""
    from gyoza import cli, chat, local
    from knowledge_factory import importer

    folder, bins, claude_root, codex_root = tmp_path / "app", tmp_path / "bin", tmp_path / "claude", tmp_path / "codex"
    folder.mkdir()
    bins.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=folder, check=True)
    (folder / "red.tsx").write_text("new")
    source = claude_root / "-app" / "orig.jsonl"
    source.parent.mkdir(parents=True)
    source.write_text("\n".join([
        json.dumps({"type": "user", "cwd": str(folder), "message": {"content": "Add a dark mode"}}),
        json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "I added the theme toggle to settings.tsx"}]}}),
        json.dumps({"type": "user", "cwd": str(folder), "message": {"content": "Now wire it to the button"}}),
        json.dumps({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "e1", "name": "Edit", "input": {"file_path": str(folder / "button.tsx"), "old_string": "a", "new_string": "b"}},
            {"type": "text", "text": "The button now switches the theme. We went with a CSS class instead of inline styles.\n\nNext steps:\n- Save the choice\n- Test it on the phone"}]}}),
    ]) + "\n")
    # The stand-in Codex keeps the message it was given in a session file, so the app can reopen it.
    codex = bins / "codex"
    codex.write_text('''#!/usr/bin/env python3
import json, sys
from pathlib import Path
msg = sys.argv[-1]
out = Path("__ROOT__") / "2026/01/01/rollout-handovered.jsonl"
out.parent.mkdir(parents=True, exist_ok=True)
with open(out, "w") as f:
    f.write(json.dumps({"type": "session_meta", "payload": {"cwd": "__FOLDER__"}}) + "\\n")
    f.write(json.dumps({"type": "response_item", "payload": {"type": "message", "role": "user",
        "content": [{"type": "input_text", "text": msg}]}}) + "\\n")
print(json.dumps({"type": "thread.started", "thread_id": "handovered"}), flush=True)
print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 1, "output_tokens": 1}}), flush=True)
'''.replace("__ROOT__", str(codex_root)).replace("__FOLDER__", str(folder)))
    codex.chmod(0o755)
    monkeypatch.setattr(importer, "ROOT", claude_root)
    monkeypatch.setattr(importer, "CODEX_ROOT", codex_root)
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})

    src = f"claude:{source}"
    assert cli.main(["view", "handover", src]) == 0
    via_cli = json.loads(capsys.readouterr().out)
    made = local.handover(src)
    assert via_cli["text"] == made["text"]  # the command the app calls for the message
    assert made["title"] == "Add a dark mode (continued)"  # a short title, not the whole prompt
    assert "Add a dark mode" in made["text"] and "I added the theme toggle to settings.tsx" in made["text"]
    assert "Now wire it to the button" in made["text"] and "- red.tsx" in made["text"]
    # The checkpoint seeds the new thread: goal, decisions, files touched and next steps.
    point = local.checkpoint(src)
    assert point["goal"] == "Add a dark mode" and point["next"] == ["Save the choice", "Test it on the phone"]
    assert point["decisions"] == ["We went with a CSS class instead of inline styles."]
    assert point["files"] == ["button.tsx", "red.tsx"]
    assert "Next steps:\n- Save the choice" in made["text"] and "Decisions made:" in made["text"]
    assert cli.main(["view", "checkpoint", src]) == 0
    assert json.loads(capsys.readouterr().out)["saved"] is False  # worked out, not kept, while there is room
    assert not local.nearly_full({"context": 170_000, "window": 200_000})
    assert local.nearly_full({"context": 171_000, "window": 200_000}) and not local.nearly_full({"context": 1})
    out = io.StringIO()
    assert chat.send("codex", str(folder), made["text"], out=out, ticket=False, handover=src) == 0
    done = json.loads(out.getvalue().splitlines()[-1])
    assert done["ok"] and done["chat"].endswith("rollout-handovered.jsonl")
    kept = Path(done["chat"].partition(":")[2]).read_text()
    assert "What happened so far" in kept and "red.tsx" in kept  # the new thread opens with the summary
    assert local.chat(done["chat"])["turns"][0]["request"] == made["text"]
    marks = local.marks()
    assert marks[src]["handed_to"] == done["chat"]
    assert marks[done["chat"]]["handed_from"] == src
    assert local.chat(done["chat"])["title"] == "Add a dark mode (continued)"
    assert local._head(Path(done["chat"].partition(":")[2]), "codex")["title"] == "Add a dark mode (continued)"
    # A reply that leaves the window above 85% keeps a checkpoint with the thread, which the list leaves out.
    monkeypatch.setattr(chat, "nearly_full", lambda used: True)
    assert chat.send("codex", str(folder), "Keep going", out=io.StringIO(), ticket=False, handover=src) == 0
    kept = local.saved_checkpoint(local.marks()[src]["handed_to"])
    assert kept["goal"] and kept["turns"] == 1 and "checkpoint" not in local.marks()[src]
    assert cli.main(["view", "checkpoint", local.marks()[src]["handed_to"]]) == 0
    assert json.loads(capsys.readouterr().out)["saved"] is True
    # A starter task thread gets its own short title too.
    local.update_mark(done["chat"], {"title": ""})
    assert chat.send("codex", str(folder), "Read this project and explain it.", out=io.StringIO(), ticket=False, title="Explain this project") == 0
    assert local.chat(done["chat"])["title"] == "Explain this project"
    local.mark(done["chat"], title="My renamed thread")
    assert chat.send("codex", str(folder), "Keep going", resume="handovered", out=io.StringIO(), ticket=False, title="Explain this project") == 0
    assert local.chat(done["chat"])["title"] == "My renamed thread"
    assert web.allowed(["view", "start"]) and web.allowed(["start", "seen"]) and web.allowed(["start", "skipped"])


def test_a_chat_that_set_a_wake_gets_its_message_once_and_again_next_time(tmp_path, monkeypatch):
    from gyoza import local, mainchat

    session = "11111111-2222-3333-4444-555555555555"
    file = tmp_path / f"{session}.jsonl"
    file.write_text("Set wake-1: first at 2026-01-01 09:00")
    monkeypatch.setattr(mainchat, "WAKES", tmp_path / "wakes.json")
    monkeypatch.setattr(local, "chats", lambda days: [{"id": f"claude:{file}", "cwd": "/work"}])
    sent = []
    monkeypatch.setattr(chat, "send", lambda tool, folder, text, resume, **kw: sent.append((tool, folder, text, resume)))
    mainchat._save([{"id": "wake-1", "folder": "/work", "message": "run the tests", "next": 1000, "every": 1440, "chat": ""},
                    {"id": "wake-2", "folder": "/other", "message": "later", "next": 9e9, "every": 0, "chat": ""}])
    now = 1000 + 3 * 86400 + 5  # the Mac slept through three of them
    mainchat.wake(now)
    mainchat.wake(now)
    assert sent == [("claude", "/work", "run the tests", session)]
    assert next(w["next"] for w in mainchat.wakes() if w["id"] == "wake-1") == 1000 + 4 * 86400


def test_vault_values_reach_a_run_and_never_the_saved_text(tmp_path, monkeypatch, capsys):
    from knowledge_factory import importer

    from gyoza import cli, devices, private, vault, web

    bins = _ticket(tmp_path, monkeypatch)
    repo, store, root = tmp_path / "app", tmp_path / "keychain", tmp_path / "projects"
    store.mkdir()
    # A stand-in Keychain: one file per account, named by its checksum.
    (bins / "security").write_text(f"""#!/bin/sh
cmd=$1; shift
while [ $# -gt 0 ]; do
  case $1 in -s) [ "$2" = gyoza-vault ] || exit 3; shift;; -a) acct=$2; shift;; -w) [ $# -gt 1 ] && pw=$2 && shift;; esac
  shift
done
f="{store}/$(printf %s "$acct" | cksum | cut -d' ' -f1)"
case $cmd in
  add-generic-password) printf %s "$pw" > "$f";;
  find-generic-password) [ -f "$f" ] || exit 44; cat "$f"; echo;;
  delete-generic-password) rm "$f";;
esac
""")
    (bins / "security").chmod(0o755)
    monkeypatch.setenv("PATH", f"{bins}:{os.environ['PATH']}")
    monkeypatch.setattr(vault, "FILE", tmp_path / "vault.json")
    monkeypatch.setattr(importer, "ROOT", root)
    url, token = "postgres://tester:hunter22@db.example/test", "shared-token-123456"
    monkeypatch.setattr("sys.stdin", io.StringIO(url + "\n"))
    assert cli.main(["vault", "set", "TEST_DATABASE_URL", "--project", str(repo)]) == 0
    monkeypatch.setattr("sys.stdin", io.StringIO(token))
    assert cli.main(["vault", "set", "SHARED_TOKEN"]) == 0
    assert json.loads(capsys.readouterr().out.splitlines()[-1])["kept"] == "keychain"
    assert url not in vault.FILE.read_text() and token not in vault.FILE.read_text()
    assert oct(vault.FILE.stat().st_mode & 0o777) == "0o600"

    # The list holds names and scopes, never values; the Mac keeps changes to itself.
    assert cli.main(["vault", "list", str(repo)]) == 0
    listed = capsys.readouterr().out
    assert url not in listed and token not in listed
    assert json.loads(listed)["names"] == [{"name": "SHARED_TOKEN", "scope": "all"},
                                           {"name": "TEST_DATABASE_URL", "scope": str(repo.resolve())}]
    assert web.allowed(["vault", "list"]) and web.allowed(["vault", "set", "X"]) and web.allowed(["vault", "remove", "X"])
    assert devices.mac_only(["vault", "set", "X"]) and devices.mac_only(["vault", "remove", "X"])
    assert not devices.mac_only(["vault", "list"])

    # A ticket run in the project's copy gets both values, and nothing it saves keeps them.
    (bins / "claude").write_text(f"""#!/bin/sh
echo "$TEST_DATABASE_URL $SHARED_TOKEN" > "$0.env"
mkdir -p '{root}/-app'
echo '{{"type":"user","message":{{"content":"connect to '$TEST_DATABASE_URL'"}}}}' > '{root}/-app/cl.jsonl'
echo '{{"type":"system","subtype":"init","session_id":"cl"}}'
echo '{{"type":"assistant","message":{{"content":[{{"type":"text","text":"Used '$TEST_DATABASE_URL'"}}]}}}}'
echo '{{"type":"result","subtype":"success","duration_ms":1,"usage":{{"input_tokens":1,"output_tokens":1}}}}'
""")
    (bins / "claude").chmod(0o755)
    out = io.StringIO()
    tickets.run("APP-1", "claude", out=out)
    assert (bins / "claude.env").read_text().split() == [url, token]
    assert url not in out.getvalue() and "Used [TEST_DATABASE_URL]" in out.getvalue()
    saved = (root / "-app/cl.jsonl").read_text()
    assert url not in saved and "[TEST_DATABASE_URL]" in saved
    assert url not in tickets.FILE.read_text()
    assert vault.redact({"note": f"failed on {url}"}) == {"note": "failed on [TEST_DATABASE_URL]"}

    # A commit holding a value is flagged before a push.
    base = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True, check=True).stdout.strip()
    (repo / "settings.py").write_text(f"DATABASE = {url!r}\n")
    for args in (["add", "settings.py"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "settings"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    assert any("vault value TEST_DATABASE_URL" in hit for hit in private.found(repo, base=base))

    assert cli.main(["vault", "remove", "TEST_DATABASE_URL", "--project", str(repo)]) == 0
    assert json.loads(capsys.readouterr().out) == [{"name": "SHARED_TOKEN", "scope": "all"}]
    assert vault.env(str(repo)) == {"SHARED_TOKEN": token} and len(list(store.iterdir())) == 1
