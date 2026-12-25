"""Git for threads: a thread can work in its own copy of the repo (a git worktree on its own branch), so
several agents can change the same project at once. From the changes pane a person can undo a file,
commit, open a pull request, or merge the copy back and remove it.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path

ROOT = Path.home() / ".gyoza" / "worktrees"
REBUILT = {".venv", "node_modules", "__pycache__", ".pytest_cache", ".ruff_cache", "target", ".DS_Store"}  # tools make these again
COAUTHOR = "Co-authored-by: Gyoza <373429774+gyoza-cook[bot]@users.noreply.github.com>"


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


def _copy_repo(copy: Path) -> Path:
    """Accept only the root of a registered linked worktree in Gyoza's copy folders."""
    if copy.parent.parent != ROOT.resolve() or not (copy / ".git").is_file():
        raise SystemExit("Choose a Gyoza copy.")
    repo = main_repo(copy)
    admin = Path(_git(copy, "rev-parse", "--absolute-git-dir"))
    backlink = admin / "gitdir"
    if not repo or repo == copy or not backlink.is_file() or Path(backlink.read_text().rstrip("\n")).resolve() != copy / ".git":
        raise SystemExit("Choose a registered Gyoza copy.")
    return repo


@contextmanager
def copy_lock(folder: str | Path, removing: bool = False):
    """Runs share the copy's git file. Removal needs it exclusively."""
    path = Path(folder).expanduser().resolve()
    parts = path.relative_to(ROOT.resolve()).parts if path.is_relative_to(ROOT.resolve()) else ()
    copy = ROOT.resolve().joinpath(*parts[:2])
    if len(parts) < 2 or not (copy / ".git").is_file():  # not a copy, or one that was removed
        yield
        return
    with (copy / ".git").open() as lock:
        try:
            fcntl.flock(lock, (fcntl.LOCK_EX if removing else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("This copy has a run or removal in progress.")
        yield


def _owners(copy: Path, items: list, chats: list):
    from . import lead, local, tickets

    owners = [t for t in items if t.get("copy") and Path(t["copy"]).resolve() == copy]
    ids = {v["chat"] for t in owners for v in tickets._threads(t).values() if v.get("chat")}
    threads = [c for c in chats if c["id"] in ids or Path(c["cwd"]).resolve().is_relative_to(copy)]
    running = any(lead.alive({**t, "status": "doing"} if t.get("pid") else t) for t in owners)
    return owners, threads, running or any(time.time() - c["time"] < local.LIVE for c in threads)


@contextmanager
def _idle_copy(copy: Path, repo: Path, manual: bool, chats: list | None = None):
    """Holds a copy that no run is using. `chats` are ones being written, which also count as runs."""
    from . import agents, tickets

    with copy_lock(copy, removing=True), tickets._change() as data:
        # The ticket reader defaults to an empty collection on a read error. Fail closed on removal.
        if not data["items"] and tickets.FILE.exists():
            try:
                data.update(json.loads(tickets.FILE.read_text()))
            except (OSError, ValueError) as e:
                raise SystemExit(f"Could not check the copy's tickets: {e}")
        owners, _, busy = _owners(copy, data["items"], chats or [])
        if busy:
            raise SystemExit("This copy has a run in progress.")
        # A project lead reviews tickets in-process while holding its turn lock.
        lead = next((a for a in agents._all() if a.get("project") == str(repo)), None) if manual and owners else None
        turn = agents._one_turn(lead["name"]) if lead else nullcontext(True)
        with turn as free:
            if not free:
                raise SystemExit("The project lead has a turn in progress. Try again when it finishes.")
            yield owners


def _rebuilt(path: Path) -> bool:
    """Whether an ignored path is something a tool writes again."""
    tauri = path.parts[-2:] == ("src-tauri", "gen")  # a `gen` folder elsewhere may be someone's work
    return bool(REBUILT & set(path.parts)) or path.name == "Cargo.lock" or tauri


def _loss(copy: Path, repo: Path, branch: str):
    status = subprocess.run(["git", "-C", str(copy), "status", "--porcelain", "-z", "--untracked-files=all",
                             "--ignored=matching", "--ignore-submodules=none"],
                            capture_output=True, text=True, errors="surrogateescape", timeout=120)
    if status.returncode:
        raise SystemExit(status.stderr.strip() or "git status failed")
    entries, files = iter(status.stdout.split("\0")), []
    for entry in filter(None, entries):
        if "R" in entry[:2] or "C" in entry[:2]:
            next(entries, None)  # the name it had before
        if not (entry.startswith("!! ") and _rebuilt(Path(entry[3:]))):
            files.append(entry)
    base = _git(copy, "config", f"branch.{branch}.gyoza-base", check=False) if branch else ""
    base_id = _git(repo, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}", check=False) if base else ""
    merged = [_git(repo, "rev-parse", "HEAD")]
    if base_id and base != branch:
        merged.append(base_id)
    commits = _git(copy, "log", "--format=%h %s", "HEAD", "--not", *merged).splitlines()
    return files, commits


def _code(copy: Path, files: list[str], commits: list[str]) -> str:
    """A short code for exactly this unsaved work: what is staged, the commits and every file's contents."""
    seen = hashlib.sha256()
    add = lambda text: seen.update(text.encode(errors="surrogateescape") + b"\0")  # noqa: E731
    add(json.dumps([files, commits, _git(copy, "ls-files", "-s")]))
    for entry in files:
        top = copy / entry[3:]
        for path in sorted(top.rglob("*")) if top.is_dir() and not top.is_symlink() else [top]:
            add(str(path.relative_to(copy)))
            if path.is_symlink():
                add(os.readlink(path))
            elif path.is_file():
                with path.open("rb") as f:
                    add(hashlib.file_digest(f, "sha256").hexdigest())
    return seen.hexdigest()[:12]


def copies() -> list[dict]:
    from . import local, tickets

    markers = sorted(ROOT.glob("*/*/.git"))
    if not markers:
        return []
    items, chats = tickets.all_tickets(), local.chats(None)
    result = []
    for marker in markers:
        copy = marker.parent
        entry = {"path": str(copy)}
        try:
            repo = _copy_repo(copy.resolve())
            owners, threads, busy = _owners(copy.resolve(), items, chats)
            branch = _git(copy, "branch", "--show-current")
            files, commits = _loss(copy, repo, branch)
            size = subprocess.check_output(["du", "-sk", str(copy)], text=True)
            try:
                with copy_lock(copy, removing=True):
                    pass
            except SystemExit:
                busy = True
            known = {c["id"] for c in threads}
            titles = [c["title"] for c in threads]
            for ticket in owners:
                for tool, thread in tickets._threads(ticket).items():
                    if thread.get("chat") not in known and thread.get("session"):
                        titles.append(f"{tool} {thread['session']}")
            entry.update(branch=branch, size=int(size.split()[0]) * 1024, files=files, commits=commits,
                         tickets=[t["id"] + " " + t["title"] for t in owners],
                         threads=titles, running=busy)
        except (OSError, SystemExit, subprocess.SubprocessError) as e:
            entry["error"] = str(e)
        result.append(entry)
    return result


def remove(folder: str, seen: str = "") -> dict:
    """Removes a copy. One with unsaved work goes only when `seen` is the code from the warning about it."""
    from . import local

    copy = Path(folder).expanduser().resolve()
    repo = _copy_repo(copy)
    result = {"removed": str(copy)}
    with _idle_copy(copy, repo, manual=True, chats=local.live()) as owners:
        branch = _git(copy, "branch", "--show-current")
        files, commits = _loss(copy, repo, branch)
        loss = []
        if files:
            loss.append("Uncommitted files: " + ", ".join(files))
        if commits:
            loss.append("Unmerged commits: " + ", ".join(commits))
        confirmed = False
        if loss:
            code = _code(copy, files, commits)
            confirmed = seen == code
            if not confirmed:  # one line: the app shows only the last line of an error
                text = ". ".join(loss).replace("\n", "\\n")
                raise SystemExit(f"Removing this copy would discard: {text} [confirm {code}]")
        _git(repo, "worktree", "remove", *(["--force"] if confirmed else []), str(copy))
        if branch == f"gyoza/{copy.name}":
            try:
                _git(repo, "branch", "-D" if confirmed else "-d", branch)
            except SystemExit as e:
                result["warning"] = f"Copy removed. Branch {branch} was kept. {e}"
        for t in owners:
            t.update(copy="", branch="")
    return result


def _install(copy: Path) -> None:
    """Gives a copy of a uv project its own .venv, so an agent can run the tests from inside its sandbox.
    A copy whose packages can't be installed is still usable."""
    from .chat import _env

    if not (copy / "uv.lock").is_file():
        return
    env = _env()
    try:
        p = subprocess.run([shutil.which("uv", path=env["PATH"]) or "uv", "sync", "--frozen"], cwd=copy, env=env,
                           capture_output=True, text=True, timeout=600)
        problem = p.stderr.strip() if p.returncode else ""
    except (OSError, subprocess.TimeoutExpired) as e:
        problem = str(e)
    if problem:
        print(f"Could not install the copy's packages: {problem}", file=sys.stderr)


def isolate(folder: str, name: str = "") -> dict:
    """A new worktree of `folder`'s repo on its own branch, made from the current commit, ready to run."""
    repo = main_repo(Path(folder).expanduser())
    if not repo:
        raise SystemExit("This folder is not a git repo, so it can't have its own copy.")
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:32] or time.strftime("%m%d-%H%M%S")
    ROOT.mkdir(parents=True, exist_ok=True)
    # Copies of one repo are made one at a time: they share its branch names and git config.
    with (ROOT / f"{repo.name}.lock").open("w") as turn:
        fcntl.flock(turn, fcntl.LOCK_EX)
        branch, dest = f"gyoza/{slug}", ROOT / repo.name / slug
        n = 2
        while dest.exists() or _git(repo, "branch", "--list", branch):
            branch, dest = f"gyoza/{slug}-{n}", ROOT / repo.name / f"{slug}-{n}"
            n += 1
        dest.parent.mkdir(parents=True, exist_ok=True)
        base = _git(repo, "branch", "--show-current") or _git(repo, "rev-parse", "--short", "HEAD")
        _git(repo, "worktree", "add", "-b", branch, str(dest), "HEAD")
        _git(repo, "config", f"branch.{branch}.gyoza-base", base)  # git drops this with the branch
    with copy_lock(dest):  # it can't be removed while its packages install
        _install(dest)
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


def work(folder: str | Path) -> str:
    """The work in a copy so far, as text: its commits, the size of its changes and its new files.
    Empty when nothing was done yet."""
    b = branch_start(folder)
    parts = {"Commits": "\n".join(f"{c['id']} {c['title']}" for c in b.get("commits", [])[:40]),
             "Changed files": _git(folder, "diff", "--stat", "--stat-count=40", b.get("start") or "HEAD", check=False),
             "New files, not committed": "\n".join(
                 _git(folder, "ls-files", "--others", "--exclude-standard", check=False).splitlines()[:40])}
    return "\n\n".join(f"{name}:\n{text}" for name, text in parts.items() if text)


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


def conflicts(folder: str | Path) -> list[str]:
    """Files an unfinished merge in this folder still has in conflict."""
    return [p for p in _git(folder, "diff", "--name-only", "--diff-filter=U", "-z", check=False).split("\0") if p]


def credit(folder: str | Path = ".", to: str = "") -> bool:
    """Whether commits Gyoza writes name it as co-author; `to` turns it on or off for every project.
    Kept in git's own settings, so one repo can differ."""
    if to not in ("", "on", "off"):
        raise SystemExit("Use on or off.")
    if to:
        _git(folder, "config", "--global", "gyoza.coauthor", "true" if to == "on" else "false")
    return _git(folder, "config", "--type=bool", "gyoza.coauthor", check=False) != "false"


def _credited(folder: str | Path) -> list[str]:
    return ["--trailer", COAUTHOR] if credit(folder) else []


def _merging(folder: str | Path) -> bool:
    return bool(_git(folder, "rev-parse", "-q", "--verify", "MERGE_HEAD", check=False))


def _merge(folder: Path, ref: str, keep: bool = False) -> list[str]:
    """Merge `ref` into the folder's branch and return the files in conflict. A merge that stops is
    undone, unless `keep` leaves its conflicts in place to be resolved."""
    if _merging(folder):
        raise SystemExit(f"{folder.name} has an unfinished merge; finish it first.")
    before = _git(folder, "rev-parse", "HEAD")
    p = subprocess.run(["git", "-C", str(folder), "merge", "--no-edit", ref], capture_output=True, text=True, timeout=120)
    if not p.returncode:
        # Only a merge commit made just now is Gyoza's own; a fast-forward brings in other people's.
        if _git(folder, "rev-parse", "--verify", "-q", "HEAD^2", check=False) and _git(folder, "rev-parse", "HEAD^1") == before:
            if trailer := _credited(folder):
                _git(folder, "commit", "--amend", "--no-edit", *trailer)
        return []
    files = conflicts(folder)
    if _merging(folder) and not (files and keep):
        _git(folder, "merge", "--abort")
    if not files:
        raise SystemExit((p.stderr or p.stdout).strip() or "git merge failed")
    return files


def base(copy: str | Path) -> str:
    """What the main checkout is on now: its branch, or its commit when it is on none."""
    repo = main_repo(copy)
    return _git(repo, "branch", "--show-current") or _git(repo, "rev-parse", "--short", "HEAD")


def commit(folder: str, message: str) -> dict:
    f = Path(folder).expanduser()
    top = Path(_git(f, "rev-parse", "--show-toplevel"))
    left = [p for p in conflicts(f) if (top / p).is_file() and b"\n<<<<<<< " in b"\n" + (top / p).read_bytes()]
    if left:
        raise SystemExit(f"Still in conflict: {', '.join(left)}")
    _git(f, "add", "-A")
    if not _git(f, "diff", "--cached", "--name-only") and not _merging(f):
        raise SystemExit("Nothing to commit.")
    _git(f, "commit", "-m", message or "Changes from Gyoza", *_credited(f))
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


def merge_back(folder: str, *, manual: bool = False) -> dict:
    """Merge a thread's copy into the main checkout's branch, then remove the copy. If they conflict,
    nothing changes and the result lists the files."""
    f = Path(folder).expanduser().resolve()
    if not is_copy(f):
        raise SystemExit("This thread works in the project folder itself; there is no copy to merge.")
    repo = _copy_repo(f)
    with _idle_copy(f, repo, manual):
        if _git(f, "status", "--porcelain"):
            raise SystemExit("Commit or undo the changes in this copy first.")
        branch = _git(f, "branch", "--show-current")
        if _git(repo, "status", "--porcelain", "--untracked-files=no"):
            raise SystemExit(f"{repo.name} has uncommitted changes; commit or stash them, then merge.")
        into, files = base(f), _merge(repo, branch)
        if files:
            return {"merged": "", "into": into, "repo": str(repo), "conflicts": files}
        _git(repo, "worktree", "remove", str(f))
        _git(repo, "branch", "-d", branch, check=False)
        return {"merged": branch, "into": into, "repo": str(repo), "conflicts": []}


def update(folder: str) -> dict:
    """Merge the main checkout's branch into a thread's copy. Conflicts stay in the copy to be resolved;
    an earlier merge whose conflicts are all resolved is finished first."""
    f = Path(folder).expanduser().resolve()
    if not is_copy(f):
        raise SystemExit("This thread works in the project folder itself; there is no copy to update.")
    source = base(f)
    if _merging(f):
        if left := conflicts(f):
            return {"from": source, "conflicts": left}
        commit(str(f), f"Merge {source}")
    if _git(f, "status", "--porcelain"):
        raise SystemExit("Commit or undo the changes in this copy first.")
    return {"from": source, "conflicts": _merge(f, source, keep=True)}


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
