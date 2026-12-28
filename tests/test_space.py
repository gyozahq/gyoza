"""Two people share a private repo: what one shares reaches the other's agents, and nothing else leaves."""

import json
import os
import subprocess
import sys
from pathlib import Path

LOOK = """
from gyoza.knowledge import _setup
from knowledge_factory.hub import PRODUCTION
import json, sys
org, store, _, me = _setup()
print(json.dumps(store.kb(sys.argv[1]).pull(PRODUCTION).files))
"""


def test_a_teammate_joins_and_sees_only_what_was_shared(tmp_path):
    repo = tmp_path / "team.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(repo)], check=True)

    class Person:
        def __init__(self, name):
            self.home = tmp_path / name
            (self.home / ".knowledge-factory").mkdir(parents=True)
            (self.home / ".knowledge-factory" / "kf.toml").write_text(
                f'hub_prefix = "company"\n[env]\nKF_PERSON = "{name}"\nKF_STORE = "local"\nKF_UNTESTED = "1"\n')
            self.env = {k: v for k, v in os.environ.items() if not k.startswith(("KF_", "GYOZA", "LANGSMITH"))} | {"HOME": str(self.home)}
            self.env["PYTHONPATH"] = os.pathsep.join(p for p in sys.path if p)
            self("workspace", "me", name)

        def __call__(self, *args):
            done = subprocess.run([sys.executable, "-m", "gyoza.cli", *args], env=self.env, cwd=self.home, capture_output=True, text=True)
            assert done.returncode == 0, done.stderr[-1500:]
            return json.loads(done.stdout) if done.stdout[:1] in "[{" else done.stdout

        def skill(self, name, text):
            path = self.home / ".claude" / "skills" / name / "SKILL.md"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)

        def chat(self, name, said):
            path = self.home / ".claude" / "projects" / "-shop" / f"{name}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("".join(json.dumps(r) + "\n" for r in [
                {"type": "user", "cwd": str(self.home), "message": {"content": said}},
                {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done."}]}}]))
            return f"claude:{path}"

        def knows(self, scope="org"):
            code = "from knowledge_factory.config import apply_env; apply_env()\n" + LOOK
            done = subprocess.run([sys.executable, "-c", code, scope], env=self.env, cwd=self.home, capture_output=True, text=True)
            assert done.returncode == 0, done.stderr[-1500:]
            return json.loads(done.stdout)

    ana, bo = Person("ana"), Person("bo")
    ana("workspace", "rename", "Tea shop")
    ana("workspace", "connect", str(repo))
    ana.skill("release-notes", "Write them short.")
    ana.skill("diary", "Very private.")
    ana.chat("secret", "My salary question")
    ana("teach", "share", "skills/release-notes/SKILL.md", "org")
    ana("share", "chat", ana.chat("plan", "Plan the menu"), "org", "Plan the menu")
    ana("workspace", "sync")

    joined = bo("workspace", "connect", str(repo))
    assert joined["name"] == "Tea shop" and [m["name"] for m in joined["members"]] == ["ana", "bo"]
    assert bo.knows() == {"skills/release-notes/SKILL.md": "Write them short."}
    [shared] = bo("view", "shared")["chats"]
    assert shared["by"] == "ana" and "Plan the menu" in bo("share", "read", shared["id"])["text"]
    everything = subprocess.run(["git", "-C", str(repo), "log", "-p", "--all"], capture_output=True, text=True, check=True).stdout
    assert "Very private" not in everything and "salary" not in everything

    # A repo that holds other work is refused and stays as it was.
    code = tmp_path / "code"
    git = ["git", "-C", str(code), "-c", "user.name=a", "-c", "user.email=a@example.com"]
    subprocess.run(["git", "init", "-q", "-b", "main", str(code)], check=True)
    (code / "app.py").write_text("")
    subprocess.run([*git, "add", "app.py"], check=True)
    subprocess.run([*git, "commit", "-qm", "App"], check=True)
    cy = Person("cy")
    done = subprocess.run([sys.executable, "-m", "gyoza.cli", "workspace", "connect", str(code)], env=cy.env, cwd=cy.home, capture_output=True, text=True)
    assert done.returncode and "holds something else" in done.stderr and cy("view", "workspace")["space"] == ""

    # A change by one reaches the other, and a chat that is no longer shared goes away.
    bo.skill("release-notes", "Write them short, with a picture.")
    bo("teach", "share", "skills/release-notes/SKILL.md", "org")
    bo("workspace", "sync")
    ana("share", "chat", f"claude:{Path(ana.home)}/.claude/projects/-shop/plan.jsonl", "off")
    assert [m["name"] for m in ana("workspace", "sync")["members"]] == ["ana", "bo"]
    assert ana.knows() == {"skills/release-notes/SKILL.md": "Write them short, with a picture."}
    bo("workspace", "sync")
    assert bo("view", "shared")["chats"] == []

    # A push the repo turns down once is sent again, and the new file is not lost.
    hook = repo / "hooks" / "pre-receive"
    hook.parent.mkdir(exist_ok=True)
    hook.write_text("#!/bin/sh\n[ ! -e once ] || { rm once; exit 1; }\n")
    hook.chmod(0o755)
    (repo / "once").touch()
    ana.skill("menus", "One page.")
    ana("teach", "share", "skills/menus/SKILL.md", "org")
    ana("workspace", "sync")
    bo("workspace", "sync")
    assert not (repo / "once").exists() and ana.knows() == bo.knows() and "skills/menus/SKILL.md" in bo.knows()

    # Ana puts Bo in a team: he gets its knowledge and chats, and someone outside the team does not see the chats.
    ana("teams", "ana", "tea")
    ana("teams", "bo", "tea")
    ana.skill("blends", "Two leaves.")
    ana("teach", "share", "skills/blends/SKILL.md", "team:tea")
    ana("share", "chat", ana.chat("blend", "Plan the blend"), "team:tea", "Plan the blend")
    ana("workspace", "sync")
    bo("workspace", "sync")
    cy("workspace", "connect", str(repo))
    assert bo.knows("team:tea") == {"skills/blends/SKILL.md": "Two leaves."}
    assert [c["title"] for c in bo("view", "shared")["chats"]] == ["Plan the blend"] and cy("view", "shared")["chats"] == []
    ana("teams", "bo")
    ana("workspace", "sync")
    bo("workspace", "sync")
    assert {"name": "bo", "teams": []} in bo("view", "people") and bo("view", "shared")["chats"] == []
