"""A chat run keeps every result the agent reports, so a later notice cannot wipe its tokens or status."""

import io
import json
import os
import subprocess
from pathlib import Path

from gyoza import chat, git, grok, lead, local, tickets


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


    # Example lines based on xAI's headless guide, not a recording of a live subscription.
    monkeypatch.setattr(grok, "ROOT", tmp_path / "grok")
    monkeypatch.setenv("PATH", str(bins))
    assert [p["tool"] for p in chat.models()] == ["claude", "codex", "grok"]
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
