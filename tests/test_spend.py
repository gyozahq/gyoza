import json
import sys
import threading
import time

from gyoza import agents, budget, chat, cli, later, tickets, web

from test_tickets import _repo


def test_a_held_message_sends_at_reset_and_budgets_stop_only_what_the_person_capped(tmp_path, monkeypatch, capsys):
    # A plan at its limit: the message waits for the reset the limit message gave.
    monkeypatch.setattr(later, "FILE", tmp_path / "later.json")
    monkeypatch.setattr(chat, "LIMITS", tmp_path / "limits.json")
    monkeypatch.setattr(chat, "_account", lambda tool: "")
    resets = time.time() + 3600
    chat._keep_limit("claude", {"resets": resets, "text": "Claude: limit reached"})
    held = later.add("chat", "claude", str(tmp_path), "fix the login", resume="s1", model="opus")
    assert held["resets"] == resets and later.items() == [held]
    started = []
    assert later.due(start=started.append) == [] and later.items() == [held]
    cmd = later.command(held)
    assert cmd[:2] == [sys.executable, "-m"] and cmd[3] == "chat" and cmd[-4:] == ["--", "claude", str(tmp_path), "fix the login"]
    assert ["--resume", "s1"] == cmd[cmd.index("--resume"):cmd.index("--resume") + 2]
    # Once it resets the message starts once, and leaves the list so another loop can't send it again.
    assert later.due(now=resets + 1, start=started.append) == [held] and started == [held]
    assert later.items() == [] and later.due(now=resets + 2, start=started.append) == []
    # The screens can hold and cancel one; a paired device cannot set an agent's budget.
    assert web.allowed(["later", "add", "chat", "tool=claude"]) and web.allowed(["later", "cancel", "x"])
    assert web.allowed(["view", "later"]) and web.allowed(["budget", "ticket", "APP-1", "tokens=5"])
    from gyoza import devices

    assert devices.mac_only(["budget", "agent", "a"]) and not devices.mac_only(["budget", "ticket", "APP-1"])
    other = later.add("chat", "codex", str(tmp_path), "later")
    assert cli.main(["later", "cancel", other["id"]]) == 0 and later.items() == []
    assert cli.main(["later", "add", "chat", "tool=claude"]) == 1
    capsys.readouterr()

    # A ticket held for the reset runs as `gyoza tickets run`.
    repo = _repo(tmp_path, monkeypatch)
    t = tickets.add(str(repo), "Fix the button")
    tick = later.add("ticket", "codex", ticket=t["id"])
    assert later.command(tick)[3:7] == ["tickets", "run", t["id"], "codex"] and tick["folder"] == str(repo)
    later.cancel(tick["id"])

    # No budget: nothing is ever held. A budget counts every run on the ticket.
    assert budget.over(None, {"tokens": 10**9}) == ""
    out = budget.set_ticket(t["id"], tokens="1000")
    assert out["budget"] == {"tokens": 1000} and out["spent"] == {"tokens": 0, "usd": 0}
    with tickets._change() as d:
        tickets._find(d, t["id"])["runs"] = [{"in": 900, "out": 200, "usd": 0.5}]
    found = tickets._find(tickets._load(), t["id"])
    assert budget.over(found["budget"], budget.ticket_spent(found)).startswith(budget.REACHED)
    # A run that would start over the budget does not start, and its ticket says why.
    tickets.begin(t["id"])
    copy = tickets.all_tickets()[0]["copy"]
    events = []

    class Out:
        def write(self, s):
            events.extend(json.loads(x) for x in s.splitlines() if x.strip())

        def flush(self):
            pass

    monkeypatch.setattr(chat, "_env", lambda: {"PATH": "/usr/bin:/bin"})
    monkeypatch.setattr(chat.subprocess, "Popen", lambda *a, **k: (_ for _ in ()).throw(AssertionError("started")))
    assert chat.send("claude", copy, "go", out=Out()) == 1
    assert events[-1]["t"] == "error" and "1.1k of 1k tokens" in events[-1]["text"]
    assert tickets._find(tickets._load(), t["id"])["note"].startswith(budget.REACHED)
    # The same applies mid-run: the reply so far plus earlier runs reach it.
    capped = tickets._find(tickets._load(), t["id"])
    assert chat._capped(capped, {"in": 0, "out": 0}) and not chat._capped({**capped, "budget": None}, {"in": 10**9})
    # Raising it clears the note; clearing it removes the budget.
    assert budget.set_ticket(t["id"], usd="2")["note"] == ""
    assert "budget" not in budget.set_ticket(t["id"])

    # The person's own thread in their project never has a budget, so it is never stopped.
    assert tickets.active(str(repo)) is None

    # An agent over its budget pauses and asks in Needs you; raising the budget lets it go on.
    monkeypatch.setattr(agents, "root", lambda: tmp_path / "agents")
    (tmp_path / "agents" / "scout").mkdir(parents=True)
    (tmp_path / "agents" / "scout" / "agent.json").write_text(json.dumps(
        {"name": "scout", "goal": "g", "every": 60, "plan": "claude-code", "next": 0}))
    assert budget.set_agent("scout", tokens="100")["budget"]["tokens"] == 100
    with (tmp_path / "agents" / "scout" / "usage.jsonl").open("a") as f:
        f.write(json.dumps({"at": time.time() + 1, "model": "x", "usage": {"input_tokens": 80, "output_tokens": 40}}) + "\n")
    assert budget.agent_spent("scout", 0)["tokens"] == 120
    out = agents.turn("scout", lead=lambda *a: (_ for _ in ()).throw(AssertionError("ran")))
    assert out["note"].startswith(budget.REACHED)
    cfg = agents.load("scout")
    assert cfg["paused"] and cfg["error"].startswith(budget.REACHED) and "scout" not in agents.due()
    cfg = budget.set_agent("scout", tokens="1000")
    assert not agents.load("scout")["paused"] and agents.load("scout")["error"] == ""
    assert agents.load("scout")["budget"]["from"] == cfg["budget"]["from"]

    # gyoza web runs the same minute loop: a held item fires once, and only one loop holds the machine lock.
    from gyoza import host, mainchat, space

    fired, started = threading.Event(), []
    original_due = later.due
    monkeypatch.setattr(later, "due", lambda: original_due(start=lambda item: (started.append(item), fired.set())))
    monkeypatch.setattr(space, "due", lambda: [])
    monkeypatch.setattr(mainchat, "wakes", lambda: [])
    monkeypatch.setattr(agents, "poll_triggers", lambda: [])
    monkeypatch.setattr(agents, "due", lambda: [])
    monkeypatch.setattr(host, "ci_poll", lambda: None)
    monkeypatch.setattr(host, "push_scan", lambda: None)
    monkeypatch.setattr(host, "learn", lambda: [])

    class FakeServer:
        def __init__(self, address, handler):
            pass
        def serve_forever(self):
            assert fired.wait(5), "gyoza web never ran the minute loop"
            raise KeyboardInterrupt
        def server_close(self):
            pass

    monkeypatch.setattr(web, "ThreadingHTTPServer", FakeServer)
    held = later.add("chat", "codex", str(tmp_path), "fire at reset")
    assert web.serve(0, open_browser=False) == 0
    assert started == [held] and later.items() == []
    calls = []
    monkeypatch.setattr(host, "tick", lambda: calls.append(1))
    with host.minute_lock() as locked:
        assert locked
        host.loop(threading.Event(), once=True)
    assert calls == []
    host.loop(threading.Event(), once=True)
    assert calls == [1]
