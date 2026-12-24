"""One team across every agent the person uses: Claude Code and Codex on this Mac, cloud agents
(such as Grok Bot) that connect over MCP with a key, and the always-on agents. Each can see who is on
the team, message another, read its inbox, and read and add to the same knowledge.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path

from . import agents

LOCAL = {"claude": "Claude Code on this Mac", "codex": "Codex on this Mac"}


def root() -> Path:
    d = Path.home() / ".gyoza" / "team"
    d.mkdir(parents=True, exist_ok=True)
    return d


def keys() -> dict:
    """Key -> member, for cloud agents that connect from outside this Mac."""
    p = root() / "keys.json"
    return json.loads(p.read_text()) if p.exists() else {}


def add_cloud(name: str, about: str = "") -> str:
    """Give a cloud agent its own key. Adding it again replaces the old key."""
    ks = {k: v for k, v in keys().items() if v["name"] != name}
    key = secrets.token_urlsafe(24)
    ks[key] = {"name": name, "about": about or f"{name} in the cloud"}
    p = root() / "keys.json"
    p.write_text(json.dumps(ks, indent=2))
    p.chmod(0o600)
    return key


def address() -> str:
    """The public address of this Mac's team server: GYOZA_TEAM_URL, or the one saved in ~/.gyoza/team/address."""
    f = root() / "address"
    url = os.environ.get("GYOZA_TEAM_URL") or (f.read_text().strip() if f.exists() else "")
    if not url:
        raise SystemExit("No public address for the team server yet. Put it in ~/.gyoza/team/address, e.g. https://team.example.com/mcp")
    return url


def seen() -> dict:
    p = root() / "seen.json"
    return json.loads(p.read_text()) if p.exists() else {}


def link(name: str) -> str:
    """The address a cloud agent connects to, with its key. Shown only to the person, to paste into that agent."""
    key = next((k for k, v in keys().items() if v["name"] == name), "") or add_cloud(name)
    return f"{address()}?key={key}"


def messages(limit: int = 50) -> list[dict]:
    """Every message between members, newest last."""
    rows = []
    for f in root().glob("*.jsonl"):
        rows += [{**json.loads(ln), "to": f.stem} for ln in f.read_text().splitlines() if ln.strip()]
    return sorted(rows, key=lambda r: r["at"])[-limit:]


def members() -> list[dict]:
    out = [{"name": "you", "about": "The person. Message them when you need a decision or an answer.", "where": "person"}]
    out += [{"name": n, "about": a, "where": "this Mac"} for n, a in LOCAL.items()]
    out += [{"name": v["name"], "about": v["about"], "where": "cloud", "seen": seen().get(v["name"], 0)} for v in keys().values()]
    out += [{"name": c["name"], "about": c["goal"], "where": "always-on agent"} for c in agents._all()]
    for m in out:
        m["unread"] = len(inbox(m["name"], peek=True)) if m["where"] != "always-on agent" else 0
    return out


def send(sender: str, to: str, text: str) -> str:
    names = {m["name"] for m in members()}
    if to not in names:
        return f"No one called {to}. On the team: {', '.join(sorted(names))}."
    row = {"at": time.time(), "from": sender, "text": text.strip()}
    if to in {c["name"] for c in agents._all()}:
        agents._write(to, {"kind": "person", "from": sender, "text": row["text"]})  # read on its next turn
    else:
        with (root() / f"{to}.jsonl").open("a") as f:
            f.write(json.dumps(row) + "\n")
    return f"Sent to {to}."


def inbox(name: str, peek: bool = False) -> list[dict]:
    """Messages not read yet. Reading marks them read unless `peek`."""
    p, seen = root() / f"{name}.jsonl", root() / f"{name}.read"
    rows = [json.loads(ln) for ln in p.read_text().splitlines() if ln.strip()] if p.exists() else []
    done = int(seen.read_text() or 0) if seen.exists() else 0
    if not peek:
        seen.write_text(str(len(rows)))
    return rows[done:]


HUMAN_ONLY = ("approve_knowledge", "approve_test", "pull_knowledge")  # a yes from the person, or a write on this Mac


def server(me: str, cloud: bool = False, team_only: bool = False):
    """The factory's tools plus the team tools, for one member. Cloud members can't approve or write here.
    `team_only` leaves out the factory's tools, for agents that already have them."""
    from mcp.server.mcpserver import MCPServer

    from knowledge_factory.mcp_server import build

    s = MCPServer("gyoza-team", instructions="Check your inbox when you start work. Use list_team and "
                  "send_message to ask another of the person's agents for help.") if team_only else build()
    for t in HUMAN_ONLY if cloud and not team_only else ():
        s.remove_tool(t)

    @s.tool(name="list_team", description="Everyone on the team: the person's agents on their Mac, "
            "in the cloud and always-on, what each is for, and how many messages wait for each.")
    def list_team() -> str:
        return "\n".join(f"{m['name']} ({m['where']}): {m['about']}" + (f", {m['unread']} unread" if m["unread"] else "")
                         for m in members())

    @s.tool(name="send_message", description="Send a message or a task to another member by name "
            "(from list_team). They read it when they next check their inbox.")
    def send_message(to: str, text: str) -> str:
        return send(me, to, text)

    @s.tool(name="check_inbox", description="Messages sent to you that you have not read yet. Check at "
            "the start of work and when asked to.")
    def check_inbox() -> str:
        rows = inbox(me)
        return "\n".join(f"From {r['from']} ({time.strftime('%d %b %H:%M', time.localtime(r['at']))}): {r['text']}"
                         for r in rows) or "No new messages."

    return s


def serve_local() -> None:
    """For Claude Code or Codex on this Mac, over stdio. GYOZA_MEMBER says which one."""
    server(os.environ.get("GYOZA_MEMBER", "claude"), team_only=True).run()


def http_app():
    """For cloud agents: every request needs a member's key, as `Authorization: Bearer <key>` or `?key=`."""
    from starlette.responses import PlainTextResponse

    class Keyed:
        def __init__(self):
            self.apps = {}

        async def __call__(self, scope, receive, send_):
            if scope["type"] == "lifespan":
                while (await receive())["type"] != "lifespan.shutdown":
                    await send_({"type": "lifespan.startup.complete"})
                return await send_({"type": "lifespan.shutdown.complete"})
            if scope["type"] != "http":
                return
            head = dict(scope["headers"]).get(b"authorization", b"").decode()
            q = dict(p.split("=", 1) for p in scope.get("query_string", b"").decode().split("&") if "=" in p)
            key = head.removeprefix("Bearer ").strip() or q.get("key", "")
            who = keys().get(key) if key else None
            if not who:
                return await PlainTextResponse("A team key is needed.", status_code=401)(scope, receive, send_)
            last = seen()
            if time.time() - last.get(who["name"], 0) > 60:  # when each cloud agent last reached the team
                (root() / "seen.json").write_text(json.dumps({**last, who["name"]: time.time()}))
            app = self.apps.get(key)
            if not app:  # one MCP app per member, started on first use
                app = self.apps[key] = server(who["name"], cloud=True).streamable_http_app(stateless_http=True, json_response=True,
                                                                               host="0.0.0.0")
                app.state.ctx = app.router.lifespan_context(app)
                await app.state.ctx.__aenter__()
            await app(scope, receive, send_)

    return Keyed()


def serve_http(port: int = 8807) -> None:
    import uvicorn

    uvicorn.run(http_app(), host="127.0.0.1", port=port, log_level="warning")
