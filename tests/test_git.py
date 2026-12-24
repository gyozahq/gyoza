import subprocess

import pytest

from gyoza import cli, git, tickets


def test_ticket_thread_copy_rewind_undo_commit_merge(tmp_path, monkeypatch):
    monkeypatch.setattr(git, "ROOT", tmp_path / "copies")
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a, cwd=repo: subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True)  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "t")
    (repo / "a.txt").write_text("one\n")
    run("add", ".")
    run("commit", "-qm", "init")

    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    t = tickets.add(str(repo), "Fix the title")
    copy = tickets.begin(t["id"])
    w = tmp_path / "copies" / "app" / "app-1-fix-the-title"
    assert t["id"] == "APP-1" and copy["copy"] == str(w) and copy["branch"] == "gyoza/app-1-fix-the-title" and copy["status"] == "doing"

    snap = git.checkpoint(str(w))["id"]
    (w / "a.txt").write_text("bad\n")
    (w / "stray.txt").write_text("x\n")
    git.rewind(str(w), snap)
    assert (w / "a.txt").read_text() == "one\n" and not (w / "stray.txt").exists()

    (w / "a.txt").write_text("two\n")
    (w / "junk.txt").write_text("x\n")
    git.undo(str(w), "junk.txt")
    assert not (w / "junk.txt").exists()

    monkeypatch.setenv("GYOZA_EDITOR", "true")
    assert cli.main(["open", str(w), "a.txt", "2"]) == 0
    with pytest.raises(SystemExit, match="outside the folder"):
        cli.main(["open", str(w), str(repo / "a.txt")])

    git.commit(str(w), "Change a")
    assert git.merge_back(str(w))["into"] == "main"
    tickets.merged(str(w))
    assert tickets.all_tickets()[0]["status"] == "done"
    assert (repo / "a.txt").read_text() == "two\n" and not w.exists()
