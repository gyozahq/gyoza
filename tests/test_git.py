import io
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest

from knowledge_factory import importer

from gyoza import accounts, chat, ci, cli, devices, git, lead, local, tickets, web


def test_ticket_thread_copy_rewind_undo_commit_merge(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    # Ignore the person's git template and hooks, so commits hold only what the test writes.
    empty = tmp_path / "empty-git"
    (empty / "info").mkdir(parents=True)
    (empty / "info" / "exclude").write_text("")
    config = tmp_path / "gitconfig"
    config.write_text(f"[core]\n\thooksPath = {empty}\n")
    monkeypatch.setenv("GIT_TEMPLATE_DIR", str(empty))
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(config))
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a, cwd=repo: subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True)  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "t")
    (repo / "a.txt").write_text("one\n")
    run("add", ".")
    run("commit", "-qm", "init")
    run("checkout", "-qb", "work")
    run("commit", "-qm", "Earlier work", "--allow-empty")

    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    (tmp_path / "tickets.json").write_text("{broken")
    with pytest.raises(SystemExit, match="Could not read the tickets file"):
        tickets.add(str(repo), "Fix the title")
    assert (tmp_path / "tickets.json").read_text() == "{broken"
    (tmp_path / "tickets.json").unlink()
    t = tickets.add(str(repo), "Fix the title")
    copy = tickets.begin(t["id"])
    w = tmp_path / "copies" / "app" / "app-1-fix-the-title"
    assert t["id"] == "APP-1" and copy["copy"] == str(w) and copy["branch"] == "gyoza/app-1-fix-the-title" and copy["status"] == "doing"

    assert chat.changes(str(w))["commits"] == []  # a new copy has no work of its own yet

    snap = git.checkpoint(str(w))["id"]
    (w / "a.txt").write_text("bad\n")
    second = git.checkpoint(str(w))["id"]
    (w / "stray.txt").write_text("x\n")
    assert git._git(w, "rev-parse", f"refs/gyoza/checkpoints/{snap}") == snap
    git.rewind(str(w), second)
    assert (w / "a.txt").read_text() == "bad\n" and not (w / "stray.txt").exists()
    (w / "stray.txt").write_text("x\n")
    git.rewind(str(w), snap)
    assert (w / "a.txt").read_text() == "one\n" and not (w / "stray.txt").exists()

    (w / "a.txt").write_text("two\n")
    (w / "junk.txt").write_text("x\n")
    git.undo(str(w), "junk.txt")
    assert not (w / "junk.txt").exists()

    run("mv", "a.txt", "b.txt", cwd=w)
    git.undo(str(w), "b.txt")
    assert (w / "a.txt").exists() and not (w / "b.txt").exists()
    run("rm", "-qf", "a.txt", cwd=w)
    git.undo(str(w), "a.txt")
    assert (w / "a.txt").read_text() == "one\n"
    (w / "a.txt").write_text("two\n")

    monkeypatch.setenv("GYOZA_EDITOR", "true")
    assert cli.main(["open", str(w), "a.txt", "2"]) == 0
    with pytest.raises(SystemExit, match="outside the folder"):
        cli.main(["open", str(w), str(repo / "a.txt")])
    assert web.allowed(["open", str(w)]) and devices.mac_only(["open", str(w)]) and not web.allowed(["open"])

    # The editor chosen in Settings opens folders and files; a missing folder and a bad line are refused.
    monkeypatch.delenv("GYOZA_EDITOR", raising=False)
    monkeypatch.setattr(cli, "EDITOR_FILE", tmp_path / "editor")
    capsys.readouterr()
    assert cli.main(["view", "editor"]) == 0 and json.loads(capsys.readouterr().out) == {"editor": "default"}
    assert cli.main(["editor", "zed"]) == 0 and json.loads(capsys.readouterr().out) == {"editor": "zed"}
    with pytest.raises(SystemExit, match="Editor is one of"):
        cli.main(["editor", "nano"])
    assert cli.main(["view", "editor"]) == 0 and json.loads(capsys.readouterr().out) == {"editor": "zed"}
    assert web.allowed(["editor", "zed"]) and devices.mac_only(["editor", "zed"])
    assert web.allowed(["view", "editor"]) and not devices.mac_only(["view", "editor"])
    bin_dir, opened = tmp_path / "bin", tmp_path / "opened"
    bin_dir.mkdir()
    fake = bin_dir / "zed"
    fake.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$@\" > '{opened}'\n")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    target = w.resolve()
    assert cli.main(["open", str(w)]) == 0 and opened.read_text().splitlines() == [str(target)]
    assert cli.main(["open", str(w), "a.txt", "2"]) == 0 and opened.read_text().splitlines() == [f"{target / 'a.txt'}:2"]
    with pytest.raises(SystemExit, match="no such folder"):
        cli.main(["open", str(tmp_path / "missing")])
    with pytest.raises(SystemExit, match="positive integer"):
        cli.main(["open", str(w), "a.txt", "0"])

    # Committed work shows since the branch the copy was made from, beside files that are not committed.
    git.commit(str(w), "Change a")
    assert git._git(w, "log", "-1", "--format=%an%n%B").splitlines() == ["t", "Change a", "", git.COAUTHOR]
    (w / "new file.txt").write_text("x\n")
    seen = chat.changes(str(w))
    assert seen["branch"] == copy["branch"] and seen["base"] == "work" and [c["title"] for c in seen["commits"]] == ["Change a"]
    assert seen["commits"][0]["author"] == "t" and seen["commits"][0]["time"] > 0 and seen["ahead"] == 1
    assert {f["path"]: (f["committed"], f["status"]) for f in seen["files"]} == {"a.txt": (True, "M"), "new file.txt": (False, "A")}
    assert "+two" in seen["diff"] and "new file.txt" in seen["diff"] and "+x" in seen["pending"] and "+two" not in seen["pending"]
    git.undo(str(w), "new file.txt")

    (repo / "a.txt").write_text("three\n")
    run("commit", "-qam", "Change a too")
    tickets.end(t["id"], ok=True)
    capsys.readouterr()
    assert cli.main(["git", "merge", str(w)]) == 0  # both changed the same line: nothing moves in the project
    assert json.loads(capsys.readouterr().out)["conflicts"] == ["a.txt"]
    assert (repo / "a.txt").read_text() == "three\n" and not (repo / ".git" / "MERGE_HEAD").exists()
    assert w.exists() and tickets.all_tickets()[0]["status"] == "review"

    assert git.update(str(w)) == {"from": "work", "conflicts": ["a.txt"]}
    assert chat.changes(str(w))["conflicts"] == ["a.txt"]
    with pytest.raises(SystemExit, match="Still in conflict: a.txt"):
        git.commit(str(w), "Too early")
    (w / "a.txt").write_text("two and three\n")
    run("config", "gyoza.coauthor", "false")
    head = git.commit(str(w), "Resolve a")["commit"]
    assert git.COAUTHOR not in git._git(w, "log", "-1", "--format=%B")
    # An agent that has just finished leaves a freshly written chat file, which doesn't hold up a merge.
    monkeypatch.setattr(local, "COPIES", git.ROOT)
    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    thread = tmp_path / "claude" / "project" / "thread.jsonl"
    thread.parent.mkdir(parents=True)
    thread.write_text(json.dumps({"type": "user", "cwd": str(w), "message": {"content": "Resolve it"}}))
    assert cli.main(["git", "merge", str(w)]) == 0
    assert git._git(repo, "rev-parse", "--short", "HEAD") == head  # a plain fast-forward
    assert tickets.all_tickets()[0]["status"] == "done"
    assert (repo / "a.txt").read_text() == "two and three\n" and not w.exists()
    good = (tmp_path / "tickets.json").read_text()
    (tmp_path / "tickets.json").write_text("not json")  # the merge still reports, and says the ticket was left
    assert "not marked done" in cli._merged(dict(merged=True), str(w))["note"]
    (tmp_path / "tickets.json").write_text(good)

    # Removing old copies is independent of merging them or changing the main checkout.
    clean, dirty, ahead = [Path(git.isolate(str(repo), name)["path"]) for name in ("clean", "dirty", "ahead")]
    (dirty / "a.txt").write_text("edited")
    (dirty / "draft.txt").write_text("draft")
    run("add", "a.txt", cwd=dirty)
    run("commit", "--allow-empty", "-qm", "Only in this copy", cwd=ahead)
    (repo / "keep.txt").write_text("main checkout only")
    (repo / "a.txt").write_text("main checkout edit")
    before = run("status", "--porcelain").stdout
    thread.write_text(json.dumps({"type": "user", "cwd": str(dirty), "message": {"content": "Edit the draft"}}))
    capsys.readouterr()
    assert cli.main(["git", "copies"]) == 0
    listed = {r["path"]: r for r in json.loads(capsys.readouterr().out)}
    assert set(listed) == {str(p) for p in (clean, dirty, ahead)}
    assert listed[str(clean)]["files"] == listed[str(clean)]["commits"] == []
    assert listed[str(ahead)]["branch"] == "gyoza/ahead" and listed[str(ahead)]["size"] > 0
    assert listed[str(dirty)]["threads"] == ["Edit the draft"] and listed[str(dirty)]["running"]
    for path in (repo, clean.parent, clean / "subfolder"):
        with pytest.raises(SystemExit, match="Gyoza copy"):
            git.remove(str(path), seen="x")
    for flag in ([], ["--confirm", "x"]):
        with pytest.raises(SystemExit, match="in progress"):
            cli.main(["git", "remove", str(dirty), *flag])
    os.utime(thread, (1, 1))

    def during_chat(*args, **kwargs):
        with pytest.raises(SystemExit, match="in progress"):
            cli.main(["git", "merge", str(clean)])
        with pytest.raises(SystemExit, match="in progress"):
            git.remove(str(clean), seen="x")
        assert lead._ready({"copy": str(clean)})[1][0] == "waiting"  # no review is paid for
        return 0

    with monkeypatch.context() as m:
        m.setattr(cli, "_refresh", lambda *args: "")
        m.setattr(chat, "send", during_chat)
        assert cli.main(["chat", "codex", str(clean), "Start a thread"]) == 0
    tickets.update(t["id"], copy=str(clean), status="doing")
    with pytest.raises(SystemExit, match="in progress"):
        git.remove(str(clean), seen="x")
    tickets.update(t["id"], status="review")
    (repo / ".git" / "info" / "exclude").write_text(".venv/\n*.pyc\nCargo.lock\ngen/\n")  # build output is not work
    for made in (".venv/lib.py", "pkg/__pycache__/x.pyc", "src-tauri/Cargo.lock", "src-tauri/gen/schema.json"):
        (clean / made).parent.mkdir(parents=True, exist_ok=True)
        (clean / made).write_text("x\n")
    assert cli.main(["git", "remove", str(clean)]) == 0 and not clean.exists()
    capsys.readouterr()
    assert cli.main(["exec", str(clean), "true"]) == 1 and "no such folder" in capsys.readouterr().out
    assert cli.main(["chat", "codex", str(clean), "Still there?"]) == 1 and not clean.exists()
    assert not tickets.all_tickets()[0]["copy"]
    for path, loss in ((dirty, "draft.txt"), (ahead, "Only in this copy")):
        args = ["git", "remove", str(path)]
        assert web.allowed(args)
        with pytest.raises(SystemExit, match=loss) as warned:
            cli.main(args)
        confirm = lambda e: ["--confirm", re.search(r"\[confirm (\w+)\]$", str(e.value))[1]]  # noqa: E731
        assert web.allowed([*args, *confirm(warned)])
        # Work added after a warning is named in a new one, even inside a new folder or a file already listed.
        for name, text in (("new/late.txt", "one"), ("new/later.txt", "two"), ("new/later.txt", "three")):
            (path / name).parent.mkdir(exist_ok=True)
            (path / name).write_text(text)
            with pytest.raises(SystemExit, match=name) as again:
                cli.main([*args, *confirm(warned)])
            warned = again
        assert path.exists() and cli.main([*args, *confirm(warned)]) == 0 and not path.exists()

    def installing(path):
        with pytest.raises(SystemExit, match="in progress"):
            git.remove(str(path))

    with monkeypatch.context() as m:
        m.setattr(git, "prepare", installing)
        git.remove(git.isolate(str(repo), "setting up")["path"])
    assert web.allowed(["git", "copies"]) and not web.allowed(["git", "remove", str(repo), "--force"])
    assert run("status", "--porcelain").stdout == before and (repo / "keep.txt").read_text() == "main checkout only"
    assert (repo / "a.txt").read_text() == "main checkout edit" and git._git(repo, "rev-parse", "--short", "HEAD") == head
    assert not git._git(repo, "branch", "--list", "gyoza/*")

    # Runs started at the same moment all keep their ticket, and the file stays valid.
    env = {**os.environ, "HOME": str(tmp_path / "home"), "PYTHONPATH": str(Path(tickets.__file__).parents[1])}
    adding = "import sys; from gyoza import tickets; tickets.add(sys.argv[1], 'Parallel')"
    procs = [subprocess.Popen([sys.executable, "-c", adding, str(repo)], env=env) for _ in range(20)]
    assert [p.wait() for p in procs] == [0] * 20
    saved = json.loads((tmp_path / "home" / ".gyoza" / "tickets.json").read_text())
    assert {t["id"] for t in saved["items"]} == {f"APP-{n}" for n in range(1, 21)}

    # Copies of one repo made at the same moment all succeed.
    copying = "import sys; from gyoza import git; git.isolate(sys.argv[1], 'same')"
    procs = [subprocess.Popen([sys.executable, "-c", copying, str(repo)], env=env) for _ in range(4)]
    assert [p.wait() for p in procs] == [0] * 4
    assert len(list((tmp_path / "home" / ".gyoza" / "worktrees").glob("*/*/.git"))) == 4


def test_changes_keep_uncommitted_work_apart_from_one_commit(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(tmp_path / "gitconfig"))
    (tmp_path / "gitconfig").write_text("")
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "Ada")
    (repo / "a.txt").write_text("one\n")
    (repo / "old.txt").write_text("keep\n")
    run("add", ".")
    run("commit", "-qm", "init")
    run("checkout", "-qb", "work")
    (repo / "a.txt").write_text("two\n")
    run("commit", "-qam", "Change a")
    run("mv", "old.txt", "renamed.txt")
    (repo / "fresh.txt").write_text("x\n")

    seen = chat.changes(str(repo))
    assert {f["path"]: f for f in seen["files"] if not f["committed"]}["renamed.txt"]["from"] == "old.txt"
    assert {f["path"]: f["status"] for f in seen["files"] if not f["committed"]} == {"renamed.txt": "R", "fresh.txt": "A"}
    one = chat.changes(str(repo), commit=seen["commits"][0]["id"])
    assert [f["path"] for f in one["files"]] == ["a.txt"] and "+two" in one["diff"] and "fresh.txt" not in one["diff"]
    assert git.file_text(str(repo), "a.txt")["text"] == "two\n"
    assert git.file_text(str(repo), "a.txt", "HEAD")["text"] == "two\n"

    # Saving a file keeps it inside the folder, and refuses paths and symlinks that lead out.
    outside = tmp_path / "outside.txt"
    outside.write_text("keep\n")
    (repo / "escape").symlink_to(outside)
    (repo / "linkdir").symlink_to(tmp_path)
    assert git.write_file(str(repo), "a.txt", "edited\n") == {"ok": True}
    assert git.file_text(str(repo), "a.txt")["text"] == "edited\n"
    monkeypatch.setattr(sys, "stdin", io.StringIO("two\n"))
    assert cli.main(["git", "save", str(repo), "a.txt"]) == 0
    assert json.loads(capsys.readouterr().out) == {"ok": True}
    assert (repo / "a.txt").read_text() == "two\n"
    assert web.allowed(["git", "save", str(repo), "a.txt"]) and not web.allowed(["git", "save", str(repo)])
    assert not devices.mac_only(["git", "save", str(repo), "a.txt"])
    for path in ("../outside.txt", str(outside), "escape", "linkdir/outside.txt"):
        with pytest.raises(SystemExit, match="outside the folder"):
            git.write_file(str(repo), path, "bad\n")
    assert outside.read_text() == "keep\n"
    for folder, path in ((repo, ".git/config"), (tmp_path, "outside.txt")):
        with pytest.raises(SystemExit, match="own working tree"):
            git.write_file(str(folder), path, "bad\n")
    assert outside.read_text() == "keep\n"
    with monkeypatch.context() as m:  # a home folder kept in git, such as one for shell settings, is not a project
        m.setattr(Path, "home", lambda: repo)
        with pytest.raises(SystemExit, match="own working tree"):
            git.write_file(str(repo), "a.txt", "bad\n")
    own = tmp_path / ".gyoza" / "settings"
    own.mkdir(parents=True)
    subprocess.run(["git", "init", "-qb", "main"], cwd=own, check=True)
    (own / "cfg").write_text("one\n")
    copy_dir = tmp_path / ".gyoza" / "worktrees" / "app" / "one"
    copy_dir.mkdir(parents=True)
    subprocess.run(["git", "init", "-qb", "main"], cwd=copy_dir, check=True)
    (copy_dir / "cfg").write_text("one\n")
    with monkeypatch.context() as m:  # Gyoza's own folder and its copies are the one exception
        m.setattr(Path, "home", lambda: tmp_path)
        m.setattr(git, "ROOT", tmp_path / ".gyoza" / "worktrees")
        for call in (lambda: git.write_file(str(own), "cfg", "bad\n"), lambda: git.file_text(str(own), "cfg")):
            with pytest.raises(SystemExit, match="own working tree"):
                call()
        assert git.write_file(str(copy_dir), "cfg", "two\n") == {"ok": True}
    assert (own / "cfg").read_text() == "one\n" and (copy_dir / "cfg").read_text() == "two\n"
    (repo / "escape").unlink()
    (repo / "linkdir").unlink()

    run("checkout", "-q", "main")
    (repo / "a.txt").write_text("three\n")
    run("commit", "-qam", "On main")
    run("checkout", "-q", "work")
    seen = chat.changes(str(repo))
    assert seen["ahead"] == 1 and seen["behind"] == 1 and seen["base"] == "main"
    run("stash", "-u", "-m", "test")
    run("checkout", "-q", "main")
    seen = chat.changes(str(repo))
    assert seen["commits"] == [] and [c["title"] for c in seen["history"]] == ["On main", "init"]

    folder = str(repo)
    run("checkout", "-qb", "review")
    lines = [f"line {i}\n" for i in range(40)]
    path = repo / "blocks.txt"
    path.write_text("".join(lines))
    run("add", "blocks.txt")
    run("commit", "-qm", "Blocks")
    lines[20] = "staged by hand\n"
    path.write_text("".join(lines))
    run("add", "blocks.txt")
    before = git.checkpoint(folder)["id"]
    lines[1] = "selected\n"
    lines[38] = "undo this\n"
    path.write_text("".join(lines))
    (repo / "math_ops.py").write_text('def add(a, b):\n    """Return the sum."""\n    return a - b\n')
    after = git.checkpoint(folder)["id"]
    last = chat.changes(folder, commit=f"turn:{before}:{after}")
    assert "staged by hand" not in last["diff"] and "+selected" in last["diff"] and "+def add" in last["diff"]
    version = chat.changes(folder)["version"]
    git.selected(folder, "commit", version, {"blocks.txt": [0]}, "One block")
    assert run("show", "HEAD:blocks.txt").stdout.decode().splitlines()[1::19] == ["selected", "line 20", "line 39"]
    with pytest.raises(SystemExit, match="moved"):
        git.selected(folder, "undo", version, {"blocks.txt": [1]})
    git.selected(folder, "undo", chat.changes(folder)["version"], {"blocks.txt": [1]})
    assert run("status", "--porcelain").stdout == b"M  blocks.txt\n?? math_ops.py\n"
    assert b"+staged by hand" in run("diff", "--cached").stdout and not run("diff").stdout

    # Exercise both CLI formats, with no network or account required.
    # The pull request under test: first its check fails, then it passes with a new comment, then it merges.
    failing_pr = dict(number=7, title="Add", state="OPEN", url="https://example.org/7", comments=[], reviews=[],
                      statusCheckRollup=[dict(name="test", conclusion="FAILURE", detailsUrl="https://github.com/example/project/actions/runs/11/job/22")])
    commented_pr = dict(number=7, title="Add", state="OPEN", url="https://example.org/7",
                        comments=[dict(body="One more thing", url="https://example.org/7#discussion")], reviews=[],
                        statusCheckRollup=[dict(name="test", conclusion="SUCCESS")])
    merged_pr = dict(number=7, title="Add", state="MERGED", url="https://example.org/7", comments=[], reviews=[],
                     statusCheckRollup=[])
    open_prs = [failing_pr] * 5 + [commented_pr] * 2 + [merged_pr]
    original = subprocess.run
    def reviewer(args, **kw):
        if args[0] == "claude":
            assert "+    return a - b" in kw["input"]
            assert args[args.index("--tools") + 1] == ""
            assert "--strict-mcp-config" in args
            return subprocess.CompletedProcess(args, 0, 'One bug.\n```json\n[{"file":"math_ops.py","line":3,"summary":"Subtracts"}]\n```', "")
        if args[0] == "codex":
            assert "--base" in args and "read-only" in args
            assert "--ignore-user-config" in args and any(x.startswith("projects=") for x in args)
            return subprocess.CompletedProcess(args, 0, f"- [P1] Subtracts — {repo}/math_ops.py:3-3\n  Should add.", "")
        if args[:3] == ["gh", "pr", "view"]:
            pr = open_prs[0] if len(open_prs) == 1 else open_prs.pop(0)
            return subprocess.CompletedProcess(args, 0, json.dumps(pr), "")
        if args[:2] == ["gh", "api"]:
            path = next((a for a in args if a.startswith("repos/")), "")
            if "/actions/runs/11/jobs" in path:
                job = dict(id=22, name="run tests", conclusion="failure", steps=[dict(name="test", conclusion="failure")])
                return subprocess.CompletedProcess(args, 0, json.dumps({"jobs": [job]}), "")
            if "/actions/jobs/22/logs" in path:
                return subprocess.CompletedProcess(args, 0, b"build OK\nAssertion failed: 1 == 2\n", "")
            if "/actions/runs/11" in path:
                run = dict(id=11, name="CI", html_url="https://github.com/example/project/actions/runs/11",
                           head_branch="review", head_sha="abc", head_commit=dict(message="Change"), conclusion="failure")
                return subprocess.CompletedProcess(args, 0, json.dumps(run), "")
            comment = dict(path="math_ops.py", line=3, body="Use addition", html_url="https://example.org/7#review")
            return subprocess.CompletedProcess(args, 0, json.dumps([[comment]]), "")
        return original(args, **kw)

    run("remote", "add", "origin", "https://github.com/example/project.git")
    with monkeypatch.context() as m:
        m.setattr(subprocess, "run", reviewer)
        m.setattr(git.shutil, "which", lambda name: name)
        status = run("status", "--porcelain").stdout
        for tool, scope in [("claude", "pending"), ("codex", "branch")]:
            finding, = chat.review(folder, tool, scope)["findings"]
            assert finding["file"] == "math_ops.py" and finding["line"] == 3
            assert run("status", "--porcelain").stdout == status
        for _ in range(2):
            pr = git.pull_status(folder)
            assert pr["checks"][0]["state"] == "FAILURE" and pr["comments"][0]["text"] == "math_ops.py:3 Use addition"
        # Pull request watch: off sends nothing, on sends each new failure and comment once, no repeats, and stops after merge.
        sent: list[str] = []

        def deliver(tool, folder, prompt, session, *, report, untrusted):
            assert report and untrusted
            sent.append(prompt)

        m.setattr(ci.chat, "send", deliver)
        m.setattr(importer, "ROOT", tmp_path / "claude")
        m.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
        claude_root = tmp_path / "claude" / "repo"
        claude_root.mkdir(parents=True)
        chat_path = claude_root / "watch.jsonl"
        rows = [dict(type="user", message={"content": "go"}, cwd=str(repo), timestamp="2000-01-01T00:00:00Z"),
                dict(type="assistant", message={"content": [{"type": "text", "text": "Done"}]}, timestamp="2000-01-02T00:00:00Z"),
                dict(type="result", subtype="success")]
        chat_path.write_text("\n".join(json.dumps(r) for r in rows))
        thread = f"claude:{chat_path}"
        cli.main(["ci", "pr", thread, "off"])  # off: nothing is sent
        cli.main(["ci", "pr", thread, "poll"])
        assert sent == []
        cli.main(["ci", "pr", thread, "on"])
        assert local.marks(internal=True)[thread]["pr"]["number"] == 7
        cli.main(["ci", "pr", thread, "poll"])  # the failing check and the review comment, once each
        assert sent[0].startswith("CI failed. Report only in this thread.") and "One more thing" not in sent[0]
        assert "https://github.com/example/project/actions/runs/11" in sent[0]
        assert "run tests" in sent[0] and "Assertion failed" in sent[0]  # failed job and its log tail
        assert "Use addition" in sent[1]
        cli.main(["ci", "poll"])  # the same failure and comment are not sent again by the background poll
        assert len(sent) == 2
        cli.main(["ci", "pr", thread, "poll"])  # a new review comment goes once
        assert len(sent) == 3 and "One more thing" in sent[2]
        cli.main(["ci", "pr", thread, "poll"])
        assert len(sent) == 3
        cli.main(["ci", "pr", thread, "poll"])  # merging stops the watch
        assert len(sent) == 3 and "pr" not in local.marks(internal=True).get(thread, {})
        open_prs[:] = [failing_pr]
        with pytest.raises(SystemExit):
            cli.main(["open-url", "file:///etc/hosts"])

    git.selected(folder, "commit", chat.changes(folder)["version"], {"math_ops.py": None}, "File")
    assert run("status", "--porcelain").stdout == b"M  blocks.txt\n"

    # One click: commit what is left with a written message, push, and open a draft pull request whose
    # title and body are written from the ask and the diff by a stand-in model, with its checks state.
    calls: dict = {}
    def opening(args, **kw):
        if args[:3] == ["gh", "gist", "create"]:
            calls["gist"] = args
            return subprocess.CompletedProcess(args, 0, "https://gist.github.com/me/abc123\n", "")
        if args[:3] == ["gh", "pr", "view"]:
            if "-q" in args:
                return subprocess.CompletedProcess(args, 0, "Filled body\n" if "body" in args else "https://example.org/7\n", "")
            return reviewer(args, **kw)
        if args[:3] == ["gh", "pr", "create"]:
            calls["create"] = args
            return subprocess.CompletedProcess(args, 0, "", "")
        if args[:3] == ["gh", "pr", "edit"]:
            calls["edit"] = args
            return subprocess.CompletedProcess(args, 0, "", "")
        if args[0] == "claude" and "--model" in args:
            calls["prompts"] = calls.get("prompts", []) + [args[2]]
            if "git commit message" in args[2]:
                return subprocess.CompletedProcess(args, 0, "Fix the sum\n", "")
            return subprocess.CompletedProcess(args, 0, '{"title": "Add numbers correctly", "body": "Fixed the subtraction.\\nRan the tests."}', "")
        if args[0] == "git" and len(args) > 3 and args[3] == "push":
            return subprocess.CompletedProcess(args, 0, "", "")
        return reviewer(args, **kw)

    with monkeypatch.context() as m:
        m.setattr(subprocess, "run", opening)
        m.setattr(git.shutil, "which", lambda name: name)
        m.setattr(tickets, "FILE", tmp_path / "pr-tickets.json")
        shot = tmp_path / "screen.png"
        shot.write_bytes(b"\x89PNG\r\n\x1a\nscreen")
        showing = tickets.add(str(repo), "Show the page")
        tickets.update(showing["id"], branch="review")
        assert tickets.add_pictures(showing["id"], [str(shot), str(shot)]) == [str(shot)]
        made = git.pull_request(folder, "Add two numbers", draft=True, screens=True)
        create = calls["create"]
        assert "--draft" in create and create[create.index("--title") + 1] == "Add numbers correctly"
        body = create[create.index("--body") + 1]
        assert "Ran the tests." in body and "## Screenshots" in body
        assert "![Screenshot 1](https://gist.githubusercontent.com/me/abc123/raw/screenshot-1.png)" in body
        assert calls["gist"][:3] == ["gh", "gist", "create"] and calls["gist"][-1].endswith("screenshot-1.png")
        assert "Add two numbers" in calls["prompts"][1] and "+staged by hand" in calls["prompts"][1]
        assert git._git(folder, "log", "-1", "--format=%s") == "Fix the sum"
        assert made["url"] == "https://example.org/7" and made["checks"][0]["state"] == "FAILURE"
        assert run("status", "--porcelain").stdout == b"" and not git._git(folder, "ls-files", "screen.png")
        # Screenshots stay off unless asked for. With no model, the GitHub CLI fills the pull request itself.
        m.setattr(chat, "available_tool", lambda *a: "")
        calls.clear()
        git.pull_request(folder)
        assert "--fill" in calls["create"] and "--draft" not in calls["create"] and "gist" not in calls and "edit" not in calls
        # Asked for screenshots, the filled body gets them too, and the command line flag does the same.
        calls.clear()
        assert cli.main(["git", "pr", str(folder), "--screens"]) == 0
        assert "--fill" in calls["create"] and "gist" in calls
        edited = calls["edit"]
        assert edited[:3] == ["gh", "pr", "edit"] and "Filled body" in edited[-1]
        assert "https://gist.githubusercontent.com/me/abc123/raw/screenshot-1.png" in edited[-1]

    # The pull requests board groups PRs from gh pr list, caches the list for a minute, and merges on the shown head.
    from gyoza import pulls

    local.remember_project(repo)
    assert tickets.add(str(repo), "Ready pull request")["id"] == "APP-1"
    pulls.clear_cache()
    now = time.time()
    iso = lambda t: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))
    head = "a" * 40
    rows = [
        dict(number=21, title="APP-1 Ready pull request", body="Ready body", url="https://example.org/21", state="OPEN",
             isDraft=False, headRefName="feat/ready", headRefOid=head, baseRefName="main", mergeable="MERGEABLE",
             mergeStateStatus="CLEAN", reviewDecision="APPROVED", additions=12, deletions=3,
             files=[dict(path="src/app.py"), dict(path="tests/test_app.py")],
             createdAt=iso(now - 172800), updatedAt=iso(now - 3600), mergedAt=None,
             statusCheckRollup=[dict(name="test", conclusion="SUCCESS", detailsUrl="https://example.org/runs/1")]),
        dict(number=22, title="Needs work", body="", url="https://example.org/22", state="OPEN",
             isDraft=False, headRefName="feat/needs", headRefOid="b" * 40, baseRefName="main", mergeable="MERGEABLE",
             mergeStateStatus="CLEAN", reviewDecision="CHANGES_REQUESTED", additions=4, deletions=1,
             files=[dict(path=".github/workflows/release.yml")],
             createdAt=iso(now - 7200), updatedAt=iso(now - 1800), mergedAt=None,
             statusCheckRollup=[dict(name="test", conclusion="FAILURE", detailsUrl="https://example.org/runs/2")]),
        dict(number=23, title="Draft one", body="", url="https://example.org/23", state="OPEN",
             isDraft=True, headRefName="feat/draft", headRefOid="c" * 40, baseRefName="main", mergeable="MERGEABLE",
             mergeStateStatus="CLEAN", reviewDecision="", additions=8, deletions=0,
             createdAt=iso(now - 86400), updatedAt=iso(now - 2400), mergedAt=None,
             statusCheckRollup=[dict(name="test", conclusion="SUCCESS", detailsUrl="https://example.org/runs/3")]),
        dict(number=24, title="Merged recently", body="", url="https://example.org/24", state="MERGED", isDraft=False,
             headRefName="feat/merged", headRefOid="d" * 40, baseRefName="main", mergeable="UNKNOWN",
             mergeStateStatus="", reviewDecision="", additions=20, deletions=5, createdAt=iso(now - 259200),
             updatedAt=iso(now - 1800), mergedAt=iso(now - 1800), statusCheckRollup=[]),
        dict(number=25, title="Merged long ago", body="", url="https://example.org/25", state="MERGED", isDraft=False,
             headRefName="feat/old", headRefOid="e" * 40, baseRefName="main", mergeable="UNKNOWN",
             mergeStateStatus="", reviewDecision="", additions=1, deletions=1, createdAt=iso(now - 900000),
             updatedAt=iso(now - 800000), mergedAt=iso(now - 800000), statusCheckRollup=[]),
        dict(number=26, title="Closed", body="", url="https://example.org/26", state="CLOSED", isDraft=False,
             headRefName="feat/closed", headRefOid="f" * 40, baseRefName="main", mergeable="UNKNOWN",
             mergeStateStatus="", reviewDecision="", additions=0, deletions=0, createdAt=iso(now - 7200),
             updatedAt=iso(now - 3600), mergedAt=None, statusCheckRollup=[]),
    ]
    local.update_mark(thread, {"pr": {"repo": "example/project", "number": 21, "sent": {"checks": [], "comments": []}}})
    list_calls, merges = [], []
    def reading(args, **kw):
        if args[0] != "gh":
            return original(args, **kw)
        if args[:3] == ["gh", "pr", "list"]:
            list_calls.append(args)
            assert args[args.index("--state") + 1] == "all" and "--json" in args
            return subprocess.CompletedProcess(args, 0, json.dumps(rows), "")
        if args[:3] == ["gh", "pr", "view"]:
            row = next(r for r in rows if r["number"] == int(args[3]))
            return subprocess.CompletedProcess(args, 0, json.dumps({**row, "comments": [dict(body="Looks good", url="https://example.org/21#c1")], "reviews": []}), "")
        if args[:3] == ["gh", "pr", "diff"]:
            return subprocess.CompletedProcess(args, 0, "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n", "")
        if args[:3] == ["gh", "pr", "merge"]:
            merges.append(args)
            return subprocess.CompletedProcess(args, 0, "", "")
        if args[:2] == ["gh", "api"]:
            path = next((a for a in args if a.startswith("repos/")), "")
            if path == "repos/example/project":
                meta = dict(allow_merge_commit=False, allow_squash_merge=True, allow_rebase_merge=False)
                return subprocess.CompletedProcess(args, 0, json.dumps(meta), "")
            comment = dict(path="a.txt", line=2, body="Change this", html_url="https://example.org/21#r1")
            return subprocess.CompletedProcess(args, 0, json.dumps([[comment]]), "")
        return original(args, **kw)

    with monkeypatch.context() as m:
        m.setattr(subprocess, "run", reading)
        m.setattr(git.shutil, "which", lambda name: name)
        capsys.readouterr()
        assert cli.main(["view", "pulls"]) == 0
        board = json.loads(capsys.readouterr().out)
        by = {pr["number"]: pr for pr in board}
        assert [by[n]["group"] for n in (21, 22, 23, 24)] == ["ready", "attention", "draft", "merged"]
        assert by[21]["checks_state"] == "passing" and by[22]["checks_state"] == "failing"
        assert (by[21]["additions"], by[21]["deletions"]) == (12, 3)
        assert by[21]["ticket"] == "APP-1" and by[21]["thread"] == thread and by[21]["watching"]
        # Each pull request carries a risk tier from its size, the paths it touches and its tests.
        assert by[21]["risk"] == {"tier": "low", "why": ["15 lines", "tests changed"]}
        assert by[22]["risk"]["tier"] == "high" and "touches CI" in by[22]["risk"]["why"]
        assert by[23]["risk"]["tier"] == "low" and by[23]["risk"]["why"] == ["8 lines"]
        assert 25 not in by and 26 not in by and len(list_calls) == 1
        assert cli.main(["view", "pulls", "--all"]) == 0 and len(list_calls) == 1
        assert len(json.loads(capsys.readouterr().out)) == len(board)
        cache = json.loads(pulls.CACHE.read_text())
        for entry in cache.values():
            entry["at"] = 0
        pulls.CACHE.write_text(json.dumps(cache))
        assert cli.main(["view", "pulls"]) == 0 and len(list_calls) == 2
        capsys.readouterr()
        assert cli.main(["prs", "show", str(repo), "21"]) == 0
        detail = json.loads(capsys.readouterr().out)
        assert detail["body"] == "Ready body" and detail["checks"][0]["name"] == "test"
        assert detail["comments"][1]["text"] == "a.txt:2 Change this"
        assert "+two" in detail["diff"] and detail["merge_methods"] == ["squash"]
        assert cli.main(["prs", "merge", str(repo), "21", head]) == 0
        assert merges == [["gh", "pr", "merge", "21", "--squash", "--match-head-commit", head]]
        with pytest.raises(SystemExit, match="does not allow"):
            cli.main(["prs", "merge", str(repo), "21", head, "--method", "rebase"])
        assert web.allowed(["view", "pulls"]) and web.allowed(["view", "pulls", "--all"])
        assert web.allowed(["prs", "show", str(repo), "21"]) and web.allowed(["prs", "review", str(repo), "21"])
        assert web.allowed(["prs", "merge", str(repo), "21", head, "--method", "squash"])
        assert devices.mac_only(["prs", "merge", str(repo), "21", head]) and not devices.mac_only(["prs", "show", str(repo), "21"])
        assert not devices.mac_only(["prs", "review", str(repo), "21"]) and not devices.mac_only(["view", "pulls"])


def test_a_ticket_moves_to_the_other_agent_when_a_plan_hits_its_limit(tmp_path, monkeypatch, capsys):
    repo, bins = tmp_path / "app", tmp_path / "bin"
    repo.mkdir()
    bins.mkdir()
    for args in (["init", "-qb", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty"]):
        subprocess.run(["git", *args], cwd=repo, check=True)
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    monkeypatch.setattr(chat, "LIMITS", tmp_path / "limits.json")
    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    monkeypatch.setattr(chat, "_env", lambda: {**os.environ, "PATH": f"{bins}:{os.environ['PATH']}"})

    def agent(tool, *events, work="true", code=0):
        """A stand-in CLI that keeps the message it was given, does some work and prints these events."""
        lines = "\n".join(json.dumps(e) for e in events)
        first, rest = lines.partition("\n")[::2]  # the session id comes first, then the work
        (bins / tool).write_text(f"#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nprintf '%s\\n' \"$@\" > '{tmp_path}/{tool}.args'\ncat <<'END'\n{first}\nEND\n{work}\ncat <<'END'\n{rest}\nEND\nexit {code}\n")
        (bins / tool).chmod(0o755)

    def run(tool, say="", access="edit"):
        out = io.StringIO()
        tickets.run("APP-1", tool, out=out, say=say, access=access)
        t = tickets.all_tickets()[0]
        return [json.loads(x) for x in out.getvalue().splitlines()], t, (tmp_path / f"{tool}.args").read_text()

    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(importer, "CODEX_ROOT", tmp_path / "codex")
    claude_file = tmp_path / "claude" / "app" / "cl.jsonl"
    codex_file = tmp_path / "codex" / "2026" / "01" / "01" / "rollout-cx.jsonl"

    def chat_file(path, context, at):
        """The session as its tool saves it: one reply, with the session's size and time."""
        path.parent.mkdir(parents=True, exist_ok=True)
        rows = [{"type": "user", "message": {"content": "go"}}, {"type": "assistant", "timestamp": at, "message": {
            "content": [{"type": "text", "text": "Title is half done"}], "usage": {"input_tokens": context}}}]
        path.write_text("\n".join(json.dumps(r) for r in rows))

    chat_file(claude_file, 1000, "2000-01-01T00:00:00Z")
    chat_file(codex_file, 1000, "2000-01-01T00:00:00Z")
    tickets.add(str(repo), "Fix the title")
    spent = "You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 4:05 AM."
    stopped = [{"type": "thread.started", "thread_id": "cx"}, {"type": "error", "message": spent},
               {"type": "turn.failed", "error": {"message": spent}}]
    agent("codex", *stopped, code=1)
    events, t, asked = run("codex")
    assert "-m\n" not in asked  # Codex keeps its own default
    assert [e["t"] for e in events] == ["session", "limit", "done"] and events[1]["text"].endswith("4:05 AM")
    assert t["status"] == "todo" and t["note"].startswith("Codex: limit reached, resets ")  # no work yet
    assert chat.limits()["codex"]["text"] == t["note"]

    tickets.update("APP-1", review="Use the sample title.")
    agent("codex", *stopped, code=1, work="echo x > title.txt")
    assert run("codex")[1]["status"] == "todo"

    # A successful CLI exit can still leave the ticket waiting for the person.
    def message(text):
        return {"type": "item.completed", "item": {"type": "agent_message", "text": text}}

    agent("codex", stopped[0], message("Here is the plan."), {"type": "turn.completed"})
    _, planned, _ = run("codex", access="plan")
    assert "Use the sample title." in tickets.prompt(planned)

    need = "Not done: I could not run the tests because the code does not compile yet.\nChecks not run: Open Settings."
    agent("codex", stopped[0], message(need), {"type": "turn.completed"}, work="echo partial > title.txt")
    events, t, asked = run("codex")
    assert "Use the sample title." in asked
    assert "Do not commit" in asked and "Gyoza commits" in asked and "another copy" in asked
    assert not events[-1]["ok"] and t["runs"][-1]["failed"] and not t["runs"][-1]["limit"]
    assert t["status"] == "todo" and t["note"] == "Your check: " + need
    copy = Path(t["copy"])
    assert git._git(copy, "status", "--porcelain") == "?? title.txt"
    assert git._git(copy, "rev-parse", "HEAD") == git._git(repo, "rev-parse", "HEAD")

    git._git(repo, "config", "user.name", "t")
    git._git(repo, "config", "user.email", "t@t")
    gap = "Open Settings. " + "Check the title. " * 36 + "Try the narrow layout."
    agent("codex", stopped[0], message("Finished. 31 passed, 0 failed. See shot.png.\nChecks not run: " + gap), {"type": "turn.completed"},
          work=r"echo ready > title.txt; printf '\211PNG\r\n\032\nshot' > shot.png")
    events, t, asked = run("codex", "Sample provided")
    assert "Use the sample title." in asked and "Checks not run:" in asked
    assert events[-1]["ok"] and not t["runs"][-1]["failed"] and t["status"] == "review"
    assert git._git(copy, "show", "HEAD:title.txt") == "ready" and not git._git(copy, "status", "--porcelain")
    assert t["note"] == ("Checks not run: " + gap)[:600] and gap in lead._made(t)
    shot = copy / "shot.png"
    assert tickets.pictures(t) == [str(shot)] and t["pictures"] == [str(shot)]  # the image the run saved
    proof = tmp_path / "proof.png"
    proof.write_bytes(b"\x89PNG\r\n\x1a\nproof")
    tickets.picture_taken(str(copy), str(proof))
    assert tickets.pictures(tickets.all_tickets()[0]) == [str(shot), str(proof)]

    agent("codex", stopped[0], message(need), message("Finished."), {"type": "turn.completed"},
          work="echo finished > title.txt")
    _, t, asked = run("codex", "Finish the title")
    assert "Use the sample title." not in asked
    assert "resume\ncx\n" in asked and "Do not commit" in asked
    assert t["status"] == "review" and t["copy"] == str(copy)
    assert t["note"] == ("Checks not run: " + gap)[:600] and gap in lead._made(t)
    assert not git._git(copy, "status", "--porcelain")
    assert git._git(copy, "show", "HEAD:title.txt") == "finished"
    assert git._git(copy, "log", "-1", "--format=%s") == "Fix the title (APP-1)"
    assert git._git(repo, "log", "-1", "--format=%s") == "init"

    agent("codex", stopped[0], message("**Checks not run**: Record audio"), {"type": "turn.completed"})
    _, t, _ = run("codex", "Check audio too")
    assert gap in lead._made(t) and "Record audio" in lead._made(t)
    tickets.update("APP-1", review="Use blue", reviewed_checks=t["unrun"])
    assert not tickets.finish(t, "Checks not run: none", "edit")
    agent("claude", {"type": "system", "subtype": "init", "session_id": "cl"}, {"type": "result", "subtype": "success"})
    _, t, asked = run("claude")
    assert t["status"] == "review" and t["note"] == "" and t["agent"] == "claude"
    assert {a: x["session"] for a, x in t["threads"].items()} == {"codex": "cx", "claude": "cl"}
    assert "Fix the title" in asked and "Codex already worked" in asked and "title.txt" in asked and "Use blue" in asked
    assert "--resume" not in asked and "--model\nopus\n" in asked  # sent back by the review: the stronger model
    assert "--model\nsonnet\n" in run("claude")[2]  # its notes are fixed: the default again
    tickets.update("APP-1", model="haiku")
    assert "--model\nhaiku\n" in run("claude")[2]  # the person's own pick wins
    tickets.update("APP-1", model="opus")

    # A limit leaves the chosen account as it was. Only a switch makes the next run use another one.
    monkeypatch.setattr(accounts, "ROOT", tmp_path / "accounts")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "main-claude"))
    (accounts.ROOT / "claude" / "work").mkdir(parents=True)

    def ask():
        out = io.StringIO()
        agent("claude", {"type": "result", "subtype": "success", "is_error": True, "result": "You've hit your 5-hour limit"},
              work=f"echo \"$CLAUDE_CONFIG_DIR\" > '{tmp_path}/folder'", code=1)
        chat.send("claude", str(repo), "go", out=out)
        return (tmp_path / "folder").read_text().strip()

    assert ask() == ask() == str(tmp_path / "main-claude")
    assert accounts.current("claude") == "main" and "claude" in chat.limits()
    assert cli.main(["accounts", "use", "claude", "work"]) == 0 and "claude" not in chat.limits()
    assert ask() == str(accounts.ROOT / "claude" / "work") and chat.limit_of("claude", "main")
    assert cli.main(["accounts", "use", "claude", "main"]) == 0
    chat._keep_limit("claude", None)
    chat._keep_limit("claude", None, "work")

    agent("codex", {"type": "thread.started", "thread_id": "cx"}, {"type": "turn.completed"})
    _, t, asked = run("codex", "Your turn")
    assert "resume\ncx\n" in asked and "Claude already worked" in asked and chat.limits() == {}
    assert "-m\n" not in asked  # a Claude model is not passed to Codex

    soon = int(time.time()) + 3600
    text = "You've hit your 5-hour limit \u00b7 resets 5:30am (Asia/Calcutta)"
    agent("claude", {"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": soon}},
          {"type": "assistant", "error": "rate_limit", "message": {"content": [{"type": "text", "text": text}]}},
          {"type": "result", "subtype": "success", "is_error": True, "result": text}, code=1)
    events, t, asked = run("claude")
    assert [e["t"] for e in events] == ["limit", "done"] and events[0]["resets"] == soon
    assert "--model\nopus\n" in asked
    assert "--resume\ncl\n" in asked and t["status"] == "todo" and t["note"] == chat.limits()["claude"]["text"]
    assert t["runs"][-1]["limit"] and t["runs"][-1]["failed"]  # the usage page counts these

    # An expired session that has grown large costs more to resume than a new thread with a summary.
    chat_file(claude_file, 200_000, "2000-01-01T00:00:00Z")
    seen = tmp_path / "seen.json"
    agent("claude", {"type": "system", "subtype": "init", "session_id": "new"},
          {"type": "result", "subtype": "success", "usage": {"cache_creation_input_tokens": 7, "output_tokens": 2}},
          work=f"sleep 1; cp '{tickets.FILE}' '{seen}'")
    _, t, asked = run("claude")
    assert "--strict-mcp-config" not in asked and "claudeMdExcludes" not in asked  # a ticket thread loads the whole setup
    assert "--resume" not in asked and "Fix the title" in asked and "An earlier run" not in asked and "Title is half done" in asked
    assert json.loads(seen.read_text())["items"][0]["session"] == "new"  # kept while the run is still going
    assert [x["session"] for x in t["history"] if x["agent"] == "claude"] == ["cl", "new"]  # the earlier thread is kept
    assert t["threads"]["claude"]["session"] == "new"  # resume still uses the newest
    assert t["runs"][-1] | {"at": 0, "ms": 0} == {"at": 0, "ms": 0, "agent": "claude", "resumed": False, "failed": False, "limit": False, "in": 7, "cache_write": 7, "cached": 0, "out": 2}

    capsys.readouterr()
    assert cli.main(["tickets", "list", str(repo), "--short"]) == 0 and capsys.readouterr().out == "APP-1 | review | Fix the title\n"

    # A thread started without the person's rules and connectors says so, and a resume starts the same way.
    agent("claude", {"type": "system", "subtype": "init", "session_id": "lean"},
          {"type": "assistant", "message": {"content": [], "usage": {"input_tokens": 9}}}, {"type": "result", "subtype": "success"})
    for resume, asked_for, start in (("", ["rules", "connectors"], 9), ("lean", [], 0)):
        out = io.StringIO()
        chat.send("claude", str(repo), "go", resume, out=out, without=asked_for)
        done = json.loads(out.getvalue().splitlines()[-1])
        asked = (tmp_path / "claude.args").read_text()
        assert done["without"] == ["rules", "connectors"] and done["start"] == start
        assert "claudeMdExcludes" in asked and "--strict-mcp-config" in asked


def test_copy_starts_from_a_branch_and_brings_listed_ignored_files(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "t")
    (repo / "a.txt").write_text("main\n")
    (repo / ".gitignore").write_text(".env\nsecret.cfg\nleak\n")
    (repo / ".worktreeinclude").write_text(".env\nleak\n")
    run("add", "a.txt", ".gitignore", ".worktreeinclude")
    run("commit", "-qm", "init")
    run("checkout", "-qb", "feature")
    (repo / "a.txt").write_text("feature\n")
    run("commit", "-qam", "On feature")
    run("checkout", "-q", "main")
    (repo / ".env").write_text("TOKEN=1\n")
    (repo / "secret.cfg").write_text("no\n")
    (repo / "leak").symlink_to("/etc/passwd")
    git.setup_command(str(repo), "printf 'ready\\n' > setup.out && cat setup.out")
    assert git.branches(str(repo)) == {"branches": ["feature", "main"], "current": "main"}

    made = git.isolate(str(repo), "from-feature", "feature")
    copy = Path(made["path"])
    assert made["base"] == "feature" and (copy / "a.txt").read_text() == "feature\n"
    assert (copy / ".env").read_text() == "TOKEN=1\n" and not (copy / "secret.cfg").exists()
    assert not (copy / "leak").exists() and (copy / "setup.out").read_text() == "ready\n"
    assert made["setup"] == "ready"
    with pytest.raises(SystemExit, match="started from feature.*main does not"):  # it would bring feature's commit along
        cli.main(["git", "merge", str(copy)])
    again = git.isolate(str(repo), "rewritten")["path"]
    run("commit", "--amend", "-qm", "init again")
    with pytest.raises(SystemExit, match="main was rewritten.*git rebase --onto main"):
        cli.main(["git", "merge", again])

    git.setup_command(str(repo), "echo boom && exit 2")
    with pytest.raises(SystemExit, match="boom"):
        git.isolate(str(repo), "fails")
    assert not (tmp_path / "copies" / "app" / "fails").exists()
    with pytest.raises(SystemExit, match="boom"):
        cli.main(["git", "copy", str(repo), "cli", "--from", "feature"])
    assert not (tmp_path / "copies" / "app" / "cli").exists()
    assert web.allowed(["git", "copy", str(repo), "n", "--from", "feature"])
    assert web.allowed(["git", "setup", str(repo), "true"]) and web.allowed(["git", "branches", str(repo)])
