import json
import subprocess
from pathlib import Path

from gyoza import cli, git


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "app"
    repo.mkdir()
    run = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    run("init", "-q", "-b", "main")
    run("config", "user.email", "t@t")
    run("config", "user.name", "t")
    (repo / "kept.txt").write_text("a\n")
    (repo / "src").mkdir()
    (repo / "src" / "app.py").write_text("x\n")
    (repo / ".gitignore").write_text("secret.txt\nignored/\n")
    run("add", ".")
    run("commit", "-qm", "init")
    (repo / "fresh.txt").write_text("new\n")
    (repo / "secret.txt").write_text("no\n")
    (repo / "ignored").mkdir()
    (repo / "ignored" / "x.txt").write_text("no\n")
    (repo / ".git" / "hidden").write_text("no\n")
    return repo


def test_view_files_lists_tracked_and_untracked_and_skips_ignored(tmp_path, capsys):
    repo = _repo(tmp_path)
    assert cli.main(["view", "files", str(repo)]) == 0
    items = json.loads(capsys.readouterr().out)["items"]
    paths = {i["path"] for i in items}
    assert {"kept.txt", "src/app.py", "fresh.txt", "src", ".gitignore"} <= paths
    assert "secret.txt" not in paths and "ignored/x.txt" not in paths and "ignored" not in paths
    assert not any(p == ".git" or p.startswith(".git/") for p in paths)
    assert next(i for i in items if i["path"] == "src")["dir"] is True
    assert next(i for i in items if i["path"] == "src/app.py")["dir"] is False


def test_view_files_matches_nested_paths(tmp_path, capsys):
    repo = _repo(tmp_path)
    nested = repo / "app" / "web" / "src" / "app"
    nested.mkdir(parents=True)
    (nested / "composer.tsx").write_text("x\n")
    assert cli.main(["view", "files", str(repo), "composer"]) == 0
    paths = [i["path"] for i in json.loads(capsys.readouterr().out)["items"]]
    assert paths[0] == "app/web/src/app/composer.tsx"
    assert git.match_path("app/web/src/app/composer.tsx", "web/src") is not None
    assert git.match_path("app/web/src/app/composer.tsx", "cmtx") is not None
    assert git.match_path("kept.txt", "zzz") is None
