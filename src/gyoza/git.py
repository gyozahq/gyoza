"""Git for threads: a thread can work in its own copy of the repo (a git worktree on its own branch), so
several agents can change the same project at once. From the changes pane a person can undo a file,
commit, open a pull request, or merge the copy back and remove it.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import time
from pathlib import Path

ROOT = Path.home() / ".gyoza" / "worktrees"


def _git(folder: str | Path, *args: str, check: bool = True) -> str:
    p = subprocess.run(["git", "-C", str(folder), *args], capture_output=True, text=True, timeout=120)
    if check and p.returncode:
        raise SystemExit((p.stderr or p.stdout).strip().splitlines()[-1] if (p.stderr or p.stdout).strip() else f"git {args[0]} failed")
    return p.stdout.strip()


def main_repo(folder: str | Path) -> Path | None:
    """The main checkout a folder belongs to (itself for a normal repo), or None outside git."""
    try:
        common = _git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir")
    except SystemExit:
        return None
    return Path(common).parent


def is_copy(folder: str | Path) -> bool:
    f = Path(folder).expanduser().resolve()
    return ROOT in f.parents


def isolate(folder: str, name: str = "") -> dict:
    """A new worktree of `folder`'s repo on its own branch, made from the current commit."""
    repo = main_repo(Path(folder).expanduser())
    if not repo:
        raise SystemExit("This folder is not a git repo, so it can't have its own copy.")
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:32] or time.strftime("%m%d-%H%M%S")
    branch, dest = f"gyoza/{slug}", ROOT / repo.name / slug
    n = 2
    while dest.exists() or _git(repo, "branch", "--list", branch):
        branch, dest = f"gyoza/{slug}-{n}", ROOT / repo.name / f"{slug}-{n}"
        n += 1
    dest.parent.mkdir(parents=True, exist_ok=True)
    base = _git(repo, "branch", "--show-current") or _git(repo, "rev-parse", "--short", "HEAD")
    _git(repo, "worktree", "add", "-b", branch, str(dest), "HEAD")
    _git(repo, "config", f"branch.{branch}.gyoza-base", base)  # git drops this with the branch
    return {"path": str(dest), "branch": branch, "base": base, "repo": str(repo)}


def branch_start(folder: str | Path) -> dict:
    """Where the folder's branch left its base: the base's name, the commit they share and the commits
    made since. The base is the one recorded by isolate, or the default branch. Empty on the default branch."""
    branch = _git(folder, "branch", "--show-current")
    if not branch:
        return {}
    exists = lambda ref: bool(_git(folder, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}", check=False))  # noqa: E731
    recorded = _git(folder, "config", f"branch.{branch}.gyoza-base", check=False)
    default = _git(folder, "symbolic-ref", "--short", "refs/remotes/origin/HEAD", check=False).removeprefix("origin/")
    for base in (recorded, default, "main", "master"):
        # The local and the pushed base can each be behind the other, so both count.
        refs = [r for r in (base, f"origin/{base}") if base and exists(r)]
        if refs:
            break
    else:
        return {}
    start = _git(folder, "merge-base", "HEAD", *refs, check=False) if branch != base else ""
    if not start:
        return {}
    log = _git(folder, "log", "--format=%h%x09%s", "HEAD", "--not", *refs)
    commits = [dict(zip(("id", "title"), line.split("\t", 1))) for line in log.splitlines()]
    return {"base": base, "start": start, "commits": commits}


def undo(folder: str, path: str) -> dict:
    """Put one file back the way it is in the last commit (a new file is deleted)."""
    f = Path(folder).expanduser()
    if _git(f, "ls-files", "--error-unmatch", "--", path, check=False):
        _git(f, "restore", "--staged", "--worktree", "--source=HEAD", "--", path)
    else:
        target = (f / path).resolve()
        if f.resolve() not in target.parents:
            raise SystemExit("That file is outside the folder.")
        target.unlink(missing_ok=True)
    return {"ok": True}


def commit(folder: str, message: str) -> dict:
    f = Path(folder).expanduser()
    _git(f, "add", "-A")
    if not _git(f, "diff", "--cached", "--name-only"):
        raise SystemExit("Nothing to commit.")
    _git(f, "commit", "-m", message or "Changes from Gyoza")
    return {"commit": _git(f, "rev-parse", "--short", "HEAD")}


def pull_request(folder: str, title: str = "") -> dict:
    """Push this branch and open a pull request with the GitHub CLI."""
    f = Path(folder).expanduser()
    if not shutil.which("gh"):
        raise SystemExit("Install the GitHub CLI (gh) and sign in to open pull requests.")
    branch = _git(f, "branch", "--show-current")
    _git(f, "push", "-u", "origin", branch)
    args = ["gh", "pr", "create", "--head", branch] + (["--title", title, "--body", ""] if title else ["--fill"])
    p = subprocess.run(args, cwd=f, capture_output=True, text=True, timeout=120)
    if p.returncode and "already exists" not in p.stderr:
        raise SystemExit((p.stderr or p.stdout).strip().splitlines()[-1])
    url = subprocess.run(["gh", "pr", "view", branch, "--json", "url", "-q", ".url"], cwd=f, capture_output=True,
                         text=True, timeout=60).stdout.strip()
    return {"url": url}


def merge_back(folder: str) -> dict:
    """Merge a thread's copy into the branch it came from, in the main checkout, then remove the copy."""
    f = Path(folder).expanduser().resolve()
    if not is_copy(f):
        raise SystemExit("This thread works in the project folder itself; there is no copy to merge.")
    if _git(f, "status", "--porcelain"):
        raise SystemExit("Commit or undo the changes in this copy first.")
    repo, branch = main_repo(f), _git(f, "branch", "--show-current")
    if _git(repo, "status", "--porcelain", "--untracked-files=no"):
        raise SystemExit(f"{repo.name} has uncommitted changes; commit or stash them, then merge.")
    _git(repo, "merge", "--no-edit", branch)
    _git(repo, "worktree", "remove", str(f))
    _git(repo, "branch", "-d", branch, check=False)
    return {"merged": branch, "into": _git(repo, "branch", "--show-current"), "repo": str(repo)}


def checkpoint(folder: str) -> dict:
    """A snapshot of every file in the folder (new files too) before an agent turn, without touching
    the branch, the commits or what is staged. Returns the snapshot's id."""
    import os
    import tempfile

    f = Path(folder).expanduser()
    if not main_repo(f):
        return {"id": ""}
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, "GIT_INDEX_FILE": str(Path(tmp) / "index")}
        run = lambda *a: subprocess.run(["git", "-C", str(f), *a], env=env, capture_output=True, text=True, timeout=120)  # noqa: E731
        run("add", "-A")
        tree = run("write-tree").stdout.strip()
    return {"id": tree}


def rewind(folder: str, snapshot: str) -> dict:
    """Put the folder's files back to a checkpoint: changed files restored, files made since removed."""
    f = Path(folder).expanduser()
    keep = set(_git(f, "ls-tree", "-r", "--name-only", snapshot).splitlines())
    now = set(_git(f, "ls-files", "-co", "--exclude-standard").splitlines())
    for extra in now - keep:
        p = (f / extra).resolve()
        if f.resolve() in p.parents:
            p.unlink(missing_ok=True)
    if keep:
        _git(f, "restore", f"--source={snapshot}", "--worktree", "--", ".")
    return {"restored": len(keep), "removed": len(now - keep)}
