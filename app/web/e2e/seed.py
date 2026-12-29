"""A made-up person's home folder for the screen smoke test: two projects, chats, tickets, agents, pull
requests and stand-ins for the command line tools. Run with HOME already set to the folder to fill."""

import json
import os
import subprocess
import time
import uuid
from pathlib import Path

from gyoza import agents, local, team, tickets

home = Path.home()
bins = home / "bin"


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def stub(name: str, body: str) -> None:
    write(bins / name, "#!/bin/sh\n" + body + "\n")
    (bins / name).chmod(0o755)


models = [{"value": "default", "resolvedModel": "claude-opus-5-6"},
          {"value": "opus", "resolvedModel": "claude-opus-5-6", "supportedEffortLevels": ["low", "high"]},
          {"value": "sonnet", "resolvedModel": "claude-sonnet-5-6", "supportedEffortLevels": ["low", "high"]},
          {"value": "claude-haiku-4-5", "overflow": True}]
answer = json.dumps({"type": "control_response", "response": {"response": {"models": models}}})
codex = json.dumps({"models": [{"slug": "gpt-6.3-astra", "display_name": "GPT-6.3-Astra", "visibility": "list",
                                "supported_reasoning_levels": ["low", "high"]}]})
pulls = json.dumps([{
    "number": 7, "title": "Add a cart total", "body": "Shows the total under the cart.", "url": "https://github.com/acme/shop/pull/7",
    "state": "OPEN", "isDraft": False, "headRefName": "cart-total", "baseRefName": "main", "headRefOid": "a" * 40,
    "additions": 12, "deletions": 3, "createdAt": "2026-01-02T10:00:00Z", "updatedAt": "2026-01-03T10:00:00Z", "mergedAt": None,
    "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "", "comments": [], "reviews": [],
    "statusCheckRollup": [{"name": "test", "conclusion": "SUCCESS", "status": "COMPLETED"}]}])
stub("sh", f'printf %s "{bins}:/usr/bin:/bin"')  # the login shell the engine asks for its PATH
stub("claude", f'''case "$1 $2" in
  "auth status") echo '{{"loggedIn":true,"subscriptionType":"max","email":"sam@example.com","orgId":"o"}}';;
  "mcp list") echo "docs: https://example.com/mcp - Connected"; echo "mail: https://example.com/mail - Needs authentication";;
  "-p --input-format") read line; echo '{answer}';;
  *) echo 1.0.0;;
esac''')
stub("codex", f'''case "$1 $2" in
  "login status") echo "Logged in using ChatGPT";;
  "debug models") echo '{codex}';;
  "mcp list") echo '[]';;
  *) echo 1.0.0;;
esac''')
stub("grok", 'echo "Default model: grok-4.6"')
stub("gh", f'''case "$1 $2" in
  "pr list") echo '{pulls}';;
  "pr view") echo '{json.dumps(json.loads(pulls)[0])}';;
  "pr diff") printf 'diff --git a/cart.py b/cart.py\\n--- a/cart.py\\n+++ b/cart.py\\n@@ -1 +1 @@\\n-total = 0\\n+total = sum(prices)\\n';;
  "api --hostname") case "$*" in *"/pulls/"*) echo '[]';; *) echo '{{"allow_squash_merge":true}}';; esac;;
  *) echo '[]';;
esac''')
for name in ("security", "crontab", "launchctl", "tailscale", "xdg-open", "open", "systemctl"):
    stub(name, "exit 1")


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


shop, site = home / "Projects" / "shop", home / "Projects" / "site"
for repo in (shop, site):
    write(repo / "cart.py", "total = 0\n")
    write(repo / "package.json", json.dumps({"scripts": {"test": "node --test", "dev": "vite"}}))
    write(repo / "CLAUDE.md", "Keep changes small.\n")
    write(repo / "AGENTS.md", "Run the tests.\n")
    write(repo / ".claude" / "skills" / "ship" / "SKILL.md", "---\nname: ship\ndescription: Ship it\n---\nShip.\n")
    git(repo, "init", "-qb", "main")
    git(repo, "config", "user.name", "Smoke Test")
    git(repo, "config", "user.email", "smoke@example.test")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "First version")
git(shop, "remote", "add", "origin", "https://github.com/acme/shop.git")
git(shop, "checkout", "-qb", "cart-total")
write(shop / "cart.py", "prices = [2, 3]\ntotal = sum(prices)\n")
git(shop, "commit", "-qam", "Add a cart total")
write(shop / "notes.md", "Still to do: tax.\n")
for repo in (shop, site):
    local.remember_project(repo)

now = time.time()
stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 3600))
claude_chat, codex_chat = str(uuid.UUID(int=1)), str(uuid.UUID(int=2))
usage = {"input_tokens": 1200, "cache_read_input_tokens": 9000, "cache_creation_input_tokens": 500, "output_tokens": 300}
write(home / ".claude" / "projects" / "-shop" / f"{claude_chat}.jsonl", "".join(json.dumps(d) + "\n" for d in [
    {"type": "user", "cwd": str(shop), "timestamp": stamp, "message": {"content": "Add a total to the cart"}},
    {"type": "assistant", "timestamp": stamp, "message": {"id": "m1", "model": "claude-sonnet-5-6", "usage": usage, "content": [
        {"type": "text", "text": "I will read the cart, then add the total."},
        {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": str(shop / "cart.py")}},
        {"type": "tool_use", "id": "t2", "name": "Edit", "input": {"file_path": str(shop / "cart.py"), "old_string": "total = 0", "new_string": "total = sum(prices)"}},
        {"type": "tool_use", "id": "t3", "name": "Bash", "input": {"command": "python3 cart.py"}}]}},
    {"type": "user", "cwd": str(shop), "timestamp": stamp, "message": {"content": [
        {"type": "tool_result", "tool_use_id": t, "content": "ok"} for t in ("t1", "t2", "t3")]}},
    {"type": "assistant", "timestamp": stamp, "message": {"id": "m2", "model": "claude-sonnet-5-6", "usage": usage,
        "content": [{"type": "text", "text": "Done. The cart shows a total; see `cart.py`.\n\n```python\ntotal = sum(prices)\n```"}]}},
]))
write(home / ".codex" / "sessions" / "2026" / "01" / "02" / f"rollout-2026-01-02T10-00-00-{codex_chat}.jsonl", "".join(json.dumps(d) + "\n" for d in [
    {"type": "session_meta", "timestamp": stamp, "payload": {"id": codex_chat, "cwd": str(site)}},
    {"type": "response_item", "timestamp": stamp, "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Fix the footer"}]}},
    {"type": "response_item", "timestamp": stamp, "payload": {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Fixed the footer."}]}},
]))

for status, title in (("todo", "Show tax"), ("doing", "Round the total"), ("review", "Add a cart total"), ("done", "Set up tests")):
    t = tickets.add(str(shop), title, "A line about the work.")
    tickets.update(t["id"], status=status)

agents.new("shop-lead", agents.LEAD_GOAL, 30, project=str(shop))
agents.new("news", "Summarise what changed each morning.", 1440)
with (agents.root() / "news" / "log.jsonl").open("w") as log:
    for row in ({"kind": "person", "text": "Keep it short."}, {"kind": "lead", "status": "ok", "note": "Nothing new yet."},
                {"kind": "worker", "title": "Read the log", "status": "done", "result": "Two commits.", "seconds": 12}):
        log.write(json.dumps({"at": now - 600, **row}) + "\n")

ask, reply = "c0nversation0001a", "c0nversation0001b"
for row in ({"id": ask, "at": now - 300, "from": "claude", "to": "codex", "text": "Can you check the cart total rounds to cents?"},
            {"id": reply, "at": now - 240, "from": "codex", "to": "claude", "text": "It does. The total is rounded in cart.py.", "reply_to": ask}):
    with (team.root() / f"{row['to']}.jsonl").open("a") as f:
        f.write(json.dumps(row) + "\n")

ids = {c["tool"]: c["id"] for p in local.projects() for c in p["chats"]}
print(json.dumps({"shop": str(shop), "conversation": ask, **ids}))
