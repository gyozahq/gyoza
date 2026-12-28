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
REBUILT = {".venv", "node_modules", "__pycache__", ".pytest_cache", ".ruff_cache", "target", "dist", ".DS_Store"}  # tools make these again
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


def pr_code(folder: str | Path) -> bool:
    from . import tickets

    try:
        root = _git(folder, "rev-parse", "--show-toplevel", check=False)
    except FileNotFoundError:
        return False
    if not root:
        return False
    branch = _git(root, "branch", "--show-current", check=False)
    if branch and _git(folder, "config", "--bool", f"branch.{branch}.gyoza-pr-code", check=False) == "true":
        return True
    t = tickets.for_folder(root, branch) or {}
    return bool(t.get("pr") or t.get("fork"))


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
        ignored = copy / entry[3:] if entry.startswith("!! ") else None
        empty = ignored and ignored.is_dir() and not any(p.is_file() or p.is_symlink() for p in ignored.rglob("*"))
        if not (ignored and (empty or _rebuilt(Path(entry[3:])))):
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


def manifests(folder: str | Path) -> list[Path]:
    """The Rust packages committed in a folder's repo, as paths to their Cargo.toml. A folder outside any repo
    never calls git, which a new Mac answers by offering to install it."""
    here = Path(folder).expanduser().absolute()
    if not any((d / ".git").exists() for d in (here, *here.parents)):
        return []
    return [Path(folder) / f for f in _git(folder, "ls-files", "*Cargo.toml", check=False).splitlines()]


def prepare(copy: str | Path) -> None:
    """Gets what a copy's tests need while there is still network, since an agent's sandbox has none:
    a .venv for a uv project, the downloaded crates for a Rust one, node_modules for each npm one.
    None of them runs the project's own install scripts.
    A copy whose packages can't be installed is still usable."""
    from .chat import _env

    copy = Path(copy)
    calls = [(["uv", "sync", "--frozen"], copy)] if (copy / "uv.lock").is_file() else []
    for manifest in manifests(copy):
        lock = str(manifest.with_name("Cargo.lock").relative_to(copy))
        locked = bool(_git(copy, "ls-files", lock))
        # Only where a new lock file is not an uncommitted change. Run from the filesystem root, so
        # Cargo settings inside the copy are not followed outside the sandbox.
        if locked or _git(copy, "check-ignore", lock, check=False):
            fetch = ["cargo", "fetch", "--manifest-path", str(manifest), *(["--locked"] if locked else [])]
            calls.append((fetch, Path(copy.anchor)))
    for lock in _git(copy, "ls-files", "package-lock.json", "*/package-lock.json", check=False).splitlines():
        if not (copy / lock).with_name("node_modules").exists():
            calls.append((["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], (copy / lock).parent))
    env = _env() if calls else {}
    for cmd, cwd in calls:
        try:
            p = subprocess.run([shutil.which(cmd[0], path=env["PATH"]) or cmd[0], *cmd[1:]], cwd=cwd, env=env,
                               capture_output=True, text=True, timeout=600)
            problem = p.stderr.strip() if p.returncode else ""
        except (OSError, subprocess.TimeoutExpired) as e:
            problem = str(e)
        if problem:
            print(f"Could not install the copy's packages: {problem}", file=sys.stderr)


def _ls_files(folder: Path, *args: str) -> set[str]:
    p = subprocess.run(["git", "-C", str(folder), "-c", "core.quotePath=false", "ls-files", "-z", *args],
                       capture_output=True, timeout=30)
    if p.returncode:
        return set()
    return {n.decode("utf-8", "surrogateescape") for n in p.stdout.split(b"\0") if n}


def _bring_included(repo: Path, dest: Path) -> None:
    """Copies ignored files listed in `.worktreeinclude` into a new worktree. Skips anything else,
    existing files, and symlinks whose target is outside the repo."""
    spec = repo / ".worktreeinclude"
    if not spec.is_file():
        return
    others = _ls_files(repo, "--others")
    skipped = _ls_files(repo, "--others", f"--exclude-from={spec}")
    ignored = _ls_files(repo, "--others", "--ignored", "--exclude-standard")
    root = repo.resolve()
    for rel in sorted((others - skipped) & ignored):
        src, target = repo / rel, dest / rel
        if target.exists() or target.is_symlink() or not (src.exists() or src.is_symlink()):
            continue
        try:
            resolved = src.resolve()
        except OSError:
            continue
        if resolved != root and root not in resolved.parents:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        if src.is_symlink():
            target.symlink_to(os.readlink(src))
        elif src.is_file():
            shutil.copy2(src, target, follow_symlinks=False)


def setup_command(folder: str, command: str | None = None) -> dict:
    """The project's copy setup command. `command` sets it; an empty string clears it."""
    repo = main_repo(Path(folder).expanduser())
    if not repo:
        raise SystemExit("This folder is not a git repo.")
    if command is not None:
        if command.strip():
            _git(repo, "config", "gyoza.setup", command.strip())
        else:
            _git(repo, "config", "--unset", "gyoza.setup", check=False)
    return {"setup": _git(repo, "config", "gyoza.setup", check=False)}


def branches(folder: str) -> dict:
    """Local branches of the folder's repo, and the one checked out now."""
    repo = main_repo(Path(folder).expanduser())
    if not repo:
        raise SystemExit("This folder is not a git repo.")
    names = [n for n in _git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").splitlines() if n]
    return {"branches": names, "current": _git(repo, "branch", "--show-current")}


def _run_setup(dest: Path, command: str) -> str:
    """Runs the project's setup command in the new copy and returns its output."""
    try:
        p = subprocess.run([os.environ.get("SHELL", "/bin/sh"), "-c", command], cwd=dest,
                           capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise SystemExit(f"The copy's setup command failed: {e}") from e
    out = ((p.stdout or "") + (p.stderr or "")).strip()
    if p.returncode:
        # The app shows only the last line of an error.
        raise SystemExit(("The copy's setup command failed: " + (out or f"exit {p.returncode}")).replace("\n", " | "))
    return out


def isolate(folder: str, name: str = "", start: str = "", *, branch: str = "", base: str = "",
            setup: bool = True) -> dict:
    """A new worktree of `folder`'s repo on its own branch, made from `start` or the current commit.
    `branch` is used instead of a new name when it has no commits beyond `start` and is not checked out.
    With `setup` off, for code the person has not trusted, nothing is run in the copy or brought into it."""
    repo = main_repo(Path(folder).expanduser())
    if not repo:
        raise SystemExit("This folder is not a git repo, so it can't have its own copy.")
    if start.startswith("-") or (start and not _git(repo, "rev-parse", "--verify", "--quiet", f"{start}^{{commit}}", check=False)):
        raise SystemExit(f"There is no branch named {start}.")
    source = start.removeprefix("refs/heads/") or _git(repo, "branch", "--show-current", check=False)
    if setup and source and _git(repo, "config", "--bool", f"branch.{source}.gyoza-pr-code", check=False) == "true":
        setup = False
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:32] or time.strftime("%m%d-%H%M%S")
    ROOT.mkdir(parents=True, exist_ok=True)
    # Copies of one repo are made one at a time: they share its branch names and git config.
    with (ROOT / f"{repo.name}.lock").open("w") as turn:
        fcntl.flock(turn, fcntl.LOCK_EX)
        own, kept = branch, ""
        branch, dest = f"gyoza/{slug}", ROOT / repo.name / slug
        n = 2
        while dest.exists() or _git(repo, "branch", "--list", branch):
            branch, dest = f"gyoza/{slug}-{n}", ROOT / repo.name / f"{slug}-{n}"
            n += 1
        dest.parent.mkdir(parents=True, exist_ok=True)
        base = base or start or _git(repo, "branch", "--show-current") or _git(repo, "rev-parse", "--short", "HEAD")
        first = _git(repo, "rev-parse", f"{start or 'HEAD'}^{{commit}}")
        if own and f"branch refs/heads/{own}" not in _git(repo, "worktree", "list", "--porcelain").splitlines():
            kept = _git(repo, "rev-parse", "--verify", "--quiet", f"refs/heads/{own}", check=False)
            if not kept or _git(repo, "merge-base", first, kept, check=False) == kept:
                branch = own
        had = branch == own and bool(kept)
        _git(repo, "worktree", "add", "-B" if had else "-b", branch, str(dest), first)
        _git(repo, "config", f"branch.{branch}.gyoza-base", base)  # git drops these with the branch
        _git(repo, "config", f"branch.{branch}.gyoza-start", first)
        if setup:
            _bring_included(repo, dest)
        else:
            _git(repo, "config", f"branch.{branch}.gyoza-pr-code", "true")
    setup_out = ""
    with copy_lock(dest):  # it can't be removed while it is being set up
        command = _git(repo, "config", "gyoza.setup", check=False)
        try:
            if command and setup:
                setup_out = _run_setup(dest, command)
        except SystemExit:
            _git(repo, "worktree", "remove", "--force", str(dest), check=False)
            if not had:
                _git(repo, "branch", "-D", branch, check=False)
            raise
        if setup:
            prepare(dest)
    return {"path": str(dest), "branch": branch, "base": base, "repo": str(repo), "setup": setup_out}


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
    commits = log(folder, "HEAD", "--not", *refs)
    ahead = int(_git(folder, "rev-list", "--count", "HEAD", "--not", *refs, check=False) or 0)
    behind = int(_git(folder, "rev-list", "--count", f"HEAD..{refs[0]}", check=False) or 0)
    return {"base": base, "start": start, "commits": commits, "ahead": ahead, "behind": behind}


def log(folder: str | Path, *rev: str, limit: int = 40) -> list[dict]:
    """Commits as short hash, subject, author and unix time, newest first."""
    text = _git(folder, "log", f"-{limit}", "--format=%h%x09%an%x09%at%x09%s", *rev, check=False)
    rows = []
    for line in text.splitlines():
        parts = line.split("\t", 3)
        if len(parts) == 4:
            rows.append({"id": parts[0], "author": parts[1], "time": int(parts[2] or 0), "title": parts[3]})
    return rows


def letter(status: str) -> str:
    """One Git status letter: M, A, D or R."""
    code = (status or "").strip()[:1]
    if code in "RC":
        return "R"
    if code in "AMD":
        return code
    return "A" if status.strip() in ("??", "A") else "M"


def names(folder: str | Path, *diff: str) -> list[dict]:
    """Files a diff touches, with Git's status letter and the old name of a rename."""
    raw = _git(folder, "-c", "core.quotePath=false", "diff", "--name-status", "-M", "-z", *diff, check=False)
    parts, files, i = [p for p in raw.split("\0") if p], [], 0
    while i < len(parts):
        status, i = parts[i], i + 1
        if status[:1] in "RC" and i + 1 < len(parts):
            files.append({"status": letter(status), "from": parts[i], "path": parts[i + 1]})
            i += 2
        elif i < len(parts):
            files.append({"status": letter(status), "path": parts[i]})
            i += 1
    return files


def commit_diff(folder: str | Path, commit: str, limit: int = 400_000) -> dict:
    """One commit's files and diff. Empty files when that commit is not in this folder."""
    if not re.fullmatch(r"[0-9a-fA-F]{4,40}", commit):
        raise SystemExit("That commit is not in this folder.")
    if not _git(folder, "rev-parse", "--verify", "--quiet", f"{commit}^{{commit}}", check=False):
        raise SystemExit("That commit is not in this folder.")
    files = names(folder, f"{commit}^", commit) if _git(folder, "rev-parse", "--verify", "--quiet", f"{commit}^", check=False) else [
        {"status": "A", "path": p} for p in _git(folder, "ls-tree", "-r", "--name-only", commit, check=False).splitlines() if p]
    diff = _git(folder, "-c", "core.quotePath=false", "show", "--format=", "--no-color", "--no-ext-diff", "-M", commit, check=False)
    return {"files": files, "diff": diff[:limit], "cut": len(diff) > limit}


def _in_tree(folder: str, path: str) -> tuple[Path, Path]:
    """The folder and file, when the file is in a project's own working tree. The home folder and
    Gyoza's own folder, apart from its copies, are never a project, even when they are git repos."""
    f = Path(folder).expanduser().resolve()
    target = (f / path).resolve()
    if f not in target.parents:
        raise SystemExit("That file is outside the folder.")
    home, own = Path.home().resolve(), (Path.home() / ".gyoza").resolve()
    settings = f == home or (f.is_relative_to(own) and not f.is_relative_to(ROOT.resolve()))
    if settings or ".git" in target.relative_to(f).parts or _git(f, "rev-parse", "--show-toplevel", check=False) != str(f):
        raise SystemExit("Only files in a project's own working tree can be saved.")
    return f, target


def file_text(folder: str, path: str, rev: str = "") -> dict:
    """A file's text in the working tree, or at `rev` when given. Missing files come back empty."""
    f, target = _in_tree(folder, path)
    if rev:
        if rev != "HEAD" and not re.fullmatch(r"[0-9a-fA-F]{4,40}\^?", rev):
            raise SystemExit("That commit is not in this folder.")
        shown = subprocess.run(["git", "-C", str(f), "-c", "core.quotePath=false", "show", f"{rev}:{path}"],
                               capture_output=True, timeout=20)
        if shown.returncode:
            return {"text": ""}
        if b"\0" in shown.stdout:
            return {"text": "", "binary": True}
        try:
            return {"text": shown.stdout.decode()}
        except UnicodeDecodeError:
            return {"text": "", "binary": True}
    try:
        raw = target.read_bytes()
    except OSError:
        return {"text": ""}
    if b"\0" in raw:
        return {"text": "", "binary": True}
    try:
        return {"text": raw.decode("utf-8")}
    except UnicodeDecodeError:
        return {"text": "", "binary": True}


def write_file(folder: str, path: str, text: str) -> dict:
    """Save a file's text in the working tree. Only files inside the folder, never through a symlink out."""
    _, target = _in_tree(folder, path)
    if not target.is_file():
        raise SystemExit("That file is not in the folder.")
    try:
        target.write_text(text, encoding="utf-8")
    except OSError as e:
        raise SystemExit(f"Could not save {path}: {e}") from e
    return {"ok": True}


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
    # A renamed file goes back under its old name; a removed one is only known to the last commit.
    moved = _git(f, "diff", "--cached", "-M", "--diff-filter=R", "--name-status", "-z", check=False).split("\0")
    old = next((a for a, b in zip(moved[1::3], moved[2::3]) if b == path), "")
    if old and _git(f, "ls-files", "--others", "--", old, check=False):
        raise SystemExit(f"A new file is now at {old}. Move it first.")
    if _git(f, "--literal-pathspecs", "ls-files", "--", path, check=False) or _git(f, "--literal-pathspecs", "ls-tree", "--name-only", "HEAD", "--", path, check=False):
        _git(f, "--literal-pathspecs", "restore", "--staged", "--worktree", "--source=HEAD", "--", *filter(None, (old, path)))
    else:
        target = f / path
        if not target.parent.resolve().is_relative_to(f.resolve()):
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


def _merge(folder: Path, ref: str, keep: bool = False, *, no_ff: bool = False) -> list[str]:
    """Merge `ref` into the folder's branch and return the files in conflict. A merge that stops is
    undone, unless `keep` leaves its conflicts in place to be resolved."""
    if _merging(folder):
        raise SystemExit(f"{folder.name} has an unfinished merge; finish it first.")
    before = _git(folder, "rev-parse", "HEAD")
    cmd = ["git", "-C", str(folder), "merge", "--no-edit", *(["--no-ff"] if no_ff else []), ref]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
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


def selected(folder: str, action: str, version: str, picks: dict, message: str = "") -> dict:
    """Whole files or numbered hunks from the pending diff. Keep unrelated staging intact."""
    import tempfile
    from . import chat

    f = Path(folder).expanduser()
    seen = chat.changes(folder)
    files = {x["path"]: x for x in seen["files"] if not x["committed"]}
    if action not in ("commit", "undo") or not picks or _merging(f) or conflicts(f):
        raise SystemExit("Select changes outside a merge first.")
    if version != seen.get("version") or not picks.keys() <= files.keys():
        raise SystemExit("The changes have moved. Choose the files or blocks again.")

    with tempfile.TemporaryDirectory() as tmp:
        index = str(Path(tmp) / "index")
        def run(*args, patch=None, temporary=False, check=True):
            env = {**os.environ, "GIT_LITERAL_PATHSPECS": "1"}
            if temporary:
                env["GIT_INDEX_FILE"] = index
            p = subprocess.run(["git", *args], cwd=f, env=env, input=patch, capture_output=True, timeout=120)
            if check and p.returncode:
                raise SystemExit(p.stderr.decode(errors="replace").strip() or "Git could not apply the selection.")
            return p

        whole, patch, staged = [], b"", b""
        for path, blocks in picks.items():
            row = files[path]
            if blocks is None:
                if row.get("from"):
                    whole.append(row["from"])
                whole.append(path)
                continue
            if row["status"] != "M" or seen["cut"] or not blocks:
                raise SystemExit("Select this file as a whole.")
            raw = run("diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "--", path).stdout
            header, *parts = re.split(rb"(?m)(?=^@@ )", raw)
            if b"old mode " in header or not set(blocks) <= set(range(len(parts))):
                raise SystemExit("Select this file as a whole.")
            patch += header + b"".join(parts[i] for i in sorted(set(blocks)))
            # Only change the real index for blocks whose staging needs to change.
            for i in sorted(set(blocks)):
                block = header + parts[i]
                reverse = action == "undo"
                if run("apply", "--cached", "--check", *(["-R"] if reverse else []), patch=block, check=False).returncode == 0:
                    staged += block
                elif run("apply", "--cached", "--check", *([] if reverse else ["-R"]), patch=block, check=False).returncode:
                    raise SystemExit("The staged version overlaps this block. Check it in Git first.")
        if staged:
            run("apply", "--cached", "--check", *(["-R"] if action == "undo" else []), patch=staged)
        if action == "undo":
            if patch:
                run("apply", "-R", patch=patch)
            if staged:
                run("apply", "--cached", "-R", patch=staged)
            for path, blocks in picks.items():
                if blocks is None:
                    undo(folder, path)
            return {"ok": True}

        if run("rev-parse", "--verify", "HEAD", check=False).returncode == 0:
            run("read-tree", "HEAD", temporary=True)
        if whole:
            run("add", "-A", "--", *whole, temporary=True)
        if patch:
            run("apply", "--cached", patch=patch, temporary=True)
        run("commit", "-m", message or "Changes from Gyoza", *_credited(f), temporary=True)
        if whole:
            run("reset", "-q", "HEAD", "--", *whole)
        if staged:
            run("apply", "--cached", patch=staged)
        return {"commit": _git(f, "rev-parse", "--short", "HEAD")}


def pull_status(folder: str) -> dict:
    """Look up the current branch even after the thread has been reopened."""
    from . import pulls

    if not pulls._repo(folder) or not shutil.which("gh"):
        return {}
    branch = _git(folder, "branch", "--show-current")
    if not branch:
        return {}
    fields = "number,url,state,title,comments,reviews,statusCheckRollup"
    p = subprocess.run(["gh", "pr", "view", branch, "--json", fields], cwd=folder,
                       capture_output=True, text=True, timeout=45)
    if p.returncode:
        if "no pull requests found" in p.stderr.lower():
            return {}
        raise SystemExit(p.stderr.strip() or "Could not read the pull request.")
    pr = json.loads(p.stdout)
    checks = [{"name": c.get("name") or c.get("context"), "state": c.get("conclusion") or c.get("status") or c.get("state"),
               "url": c.get("detailsUrl") or c.get("targetUrl")} for c in pr["statusCheckRollup"]]
    comments = pulls._comments(folder, pr["number"], pr)
    return {**{k: pr[k] for k in ("number", "url", "title", "state")}, "checks": checks, "comments": comments}


WRITE_PR = """Write a pull request title and body for this change. The thread asked: {ask}
Say what changed and how it was checked, in a few short sentences with plain words.
Return only a JSON object like {{"title": "Short title", "body": "Body text"}}.

Diff:
{diff}"""
WRITE_COMMIT = "Write one short git commit message (imperative, plain words) for this diff:\n\n{diff}"


def _json(text: str) -> dict:
    """The JSON object in a model's answer, with or without code fences."""
    fenced = re.search(r"```(?:json)?\s*\n(.*?)\n\s*```", text, re.S)
    try:
        value = json.loads(fenced[1] if fenced else text)
    except (ValueError, TypeError):
        return {}
    return value if isinstance(value, dict) else {}


def _asked(prompt: str, folder: Path, timeout: int = 120) -> str:
    """Asks the thread's plan for a short answer, headlessly, like a project pick. Empty when none can."""
    from . import chat

    tool = chat.available_tool("claude", chat.limits())
    if not tool:
        return ""
    cmd = (["claude", "-p", prompt, "--model", "haiku", "--tools", "", "--strict-mcp-config",
            "--setting-sources", "", "--no-session-persistence"] if tool == "claude" else
           ["codex", "exec", "--ephemeral", "--skip-git-repo-check", *chat.codex_project_flags(str(folder)),
            "--disable", "shell_tool", "-s", "read-only", prompt])
    try:
        done = subprocess.run(cmd, cwd=folder, env=chat.untrusted_env(), stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout.strip() if done.returncode == 0 else ""


def _ask_text(folder: Path) -> str:
    """The thread's ask for this folder: its tickets' titles and the threads that ran in it."""
    from . import local, tickets

    owners, threads, _ = _owners(folder.resolve(), tickets.all_tickets(), local.chats(None))
    asks = [t["title"] for t in owners if t.get("title")] + [c["title"] for c in threads if c.get("title")]
    return " ".join(dict.fromkeys(asks))[:4000]


def _pr_pictures(folder: Path, branch: str) -> list[str]:
    """The screenshots the ticket whose work this pull request carries has taken."""
    from . import images, tickets

    t = tickets.for_folder(str(folder), branch)
    if not t:
        return []
    found = []
    for path in tickets.pictures(t):
        try:
            p = Path(path)
            if not p.is_file():
                continue
            with p.open("rb") as fh:
                head = fh.read(2000)
            if images._kind(head):
                found.append(str(p))
        except OSError:
            continue
    return found


def _upload_pictures(folder: Path, branch: str, files: list[str]) -> list[tuple[str, str]]:
    """Uploads screenshots in one gist through gh, giving each its raw link. Empty when gh cannot upload."""
    import shutil
    import tempfile
    from urllib.parse import quote

    with tempfile.TemporaryDirectory(prefix="gyoza-pr-") as tmp:
        copied = []
        for n, path in enumerate(files, 1):
            ext = Path(path).suffix.lower()
            if ext not in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"):
                ext = ".png"
            dest = Path(tmp) / f"screenshot-{n}{ext}"
            try:
                shutil.copyfile(path, dest)
            except OSError:
                continue
            copied.append((path, dest))
        if not copied:
            return []
        try:
            p = subprocess.run(["gh", "gist", "create", "-d", f"Screenshots for {branch}", *[str(d) for _, d in copied]],
                               cwd=folder, capture_output=True, text=True, timeout=120)
        except (OSError, subprocess.TimeoutExpired):
            return []
        if p.returncode:
            return []
        gist = next((line.strip() for line in reversed(p.stdout.splitlines()) if line.strip().startswith("https://gist.github.com/")), "")
        match = re.match(r"https://gist\.github\.com/([^/]+)/([0-9a-f]+)", gist)
        if not match:
            return []
        raw = f"https://gist.githubusercontent.com/{match[1]}/{match[2]}/raw/"
        return [(path, raw + quote(dest.name)) for path, dest in copied]


def _shots_body(links: list[tuple[str, str]]) -> str:
    if not links:
        return ""
    return "## Screenshots\n\n" + "\n\n".join(f"![Screenshot {n}]({url})" for n, (_, url) in enumerate(links, 1))


def pull_request(folder: str, title: str = "", draft: bool = False, screens: bool = False) -> dict:
    """Push this branch and open a pull request. Anything left uncommitted is committed first, and the
    commit message, title and body are written from the thread's ask and the diff when a model is
    available; otherwise the GitHub CLI fills them. With `screens`, the ticket's screenshots go in a gist
    and the body."""
    from . import chat, private

    f = Path(folder).expanduser()
    if not shutil.which("gh"):
        raise SystemExit("Install the GitHub CLI (gh) and sign in to open pull requests.")
    branch = _git(f, "branch", "--show-current")
    if not branch:
        raise SystemExit("This folder is not on a branch.")
    if _git(f, "status", "--porcelain"):
        pending = chat.changes(str(f))["pending"]
        message = _asked(WRITE_COMMIT.format(diff=pending[:40_000]), f) or ""
        commit(f, message)
    ask = title or _ask_text(f)
    if found := private.found(f):
        raise SystemExit("Not pushed, private details: " + "; ".join(found[:3]))
    _git(f, "push", "-u", "origin", branch)
    shots = _shots_body(_upload_pictures(f, branch, _pr_pictures(f, branch))) if screens else ""
    args = ["gh", "pr", "create", "--head", branch, *(["--draft"] if draft else [])]
    if ask:
        diff = chat.changes(str(f))["diff"]
        written = _json(_asked(WRITE_PR.format(ask=ask, diff=diff[:40_000]), f))
    else:
        written = {}
    if written.get("title") and written.get("body"):
        body = written["body"].strip()
        args += ["--title", written["title"], "--body", f"{body}\n\n{shots}" if shots else body]
    elif title:
        args += ["--title", title, "--body", shots]
    else:
        args += ["--fill"]
    p = subprocess.run(args, cwd=f, capture_output=True, text=True, timeout=120)
    if p.returncode and "already exists" not in p.stderr:
        raise SystemExit((p.stderr or p.stdout).strip().splitlines()[-1])
    if shots and not ((written.get("title") and written.get("body")) or title):
        viewed = subprocess.run(["gh", "pr", "view", branch, "--json", "body", "-q", ".body"], cwd=f, capture_output=True,
                                text=True, timeout=60)
        if viewed.returncode == 0:
            body = viewed.stdout.strip()
            subprocess.run(["gh", "pr", "edit", branch, "--body", f"{body}\n\n{shots}" if body else shots], cwd=f,
                           capture_output=True, text=True, timeout=60)
    url = subprocess.run(["gh", "pr", "view", branch, "--json", "url", "-q", ".url"], cwd=f, capture_output=True,
                         text=True, timeout=60).stdout.strip()
    return {"url": url, **pull_status(folder)}


def stops_merge(folder: str | Path) -> str:
    """Why merging this copy would bring along commits that are not its own; empty if it would not."""
    from . import tickets

    f = Path(folder).expanduser().resolve()
    repo, branch = _copy_repo(f), _git(f, "branch", "--show-current")
    start = _git(repo, "config", f"branch.{branch}.gyoza-start", check=False) or branch_start(f).get("start", "")
    has = lambda ref: _git(repo, "merge-base", start, ref, check=False) == start  # noqa: E731
    if not start or not has(branch) or has("HEAD"):
        return ""
    if number := next((t["pr"] for t in tickets.all_tickets() if t.get("pr") and t["copy"] and Path(t["copy"]).resolve() == f), 0):
        return (f"This copy fixes pull request #{number}, so it is not merged on its own. Take the pull request again "
                f"with `gyoza prs take {repo} {number}`, which brings the fix along.")
    source, into = _git(repo, "config", f"branch.{branch}.gyoza-base", check=False) or "another branch", base(f)
    if source == into:
        return (f"This copy started from {into}, but {into} was rewritten after the copy was made, so merging would "
                f"bring the old commits back. In the copy, run `git rebase --onto {into} {start[:9]} {branch}`, "
                "then merge again.")
    return (f"This copy started from {source}, which has commits that {into} does not. Merging would bring them "
            f"into {into}. Merge {source} into {into} first, or check out {source} in {repo.name} and merge there.")


def merge_back(folder: str, *, manual: bool = False) -> dict:
    """Merge a thread's copy into the main checkout's branch, then remove the copy. If they conflict,
    nothing changes and the result lists the files. Stops if other commits would come along."""
    f = Path(folder).expanduser().resolve()
    if not is_copy(f):
        raise SystemExit("This thread works in the project folder itself; there is no copy to merge.")
    repo = _copy_repo(f)
    with _idle_copy(f, repo, manual):
        branch = _git(f, "branch", "--show-current")
        if why := stops_merge(f):
            raise SystemExit(why)
        if _git(f, "status", "--porcelain"):
            raise SystemExit("Commit or undo the changes in this copy first.")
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
    import tempfile

    f = Path(folder).expanduser()
    if not main_repo(f):
        return {"id": ""}
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, "GIT_INDEX_FILE": str(Path(tmp) / "index")}
        run = lambda *a: subprocess.run(["git", "-C", str(f), *a], env=env, capture_output=True, text=True, timeout=120)  # noqa: E731
        if run("add", "-A").returncode:
            return {"id": ""}
        tree = run("write-tree").stdout.strip()
        # Keep snapshots reachable when Git prunes loose objects.
        if not tree or run("update-ref", f"refs/gyoza/checkpoints/{tree}", tree).returncode:
            return {"id": ""}
    return {"id": tree}


def rewind(folder: str, snapshot: str) -> dict:
    """Put the folder's files back to a checkpoint: changed files restored, files made since removed."""
    f = Path(folder).expanduser()
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", snapshot) or _git(f, "cat-file", "-t", snapshot) != "tree":
        raise SystemExit("Invalid checkpoint")

    def paths(*args):
        raw = subprocess.check_output(["git", "-C", str(f), *args, "-z"])
        return set(os.fsdecode(raw).split("\0")) - {""}

    keep = paths("ls-tree", "-r", "--name-only", snapshot)
    now = paths("ls-files", "-co", "--exclude-standard")
    for extra in now - keep:
        p = f / extra
        if p.parent.resolve().is_relative_to(f.resolve()) and (p.is_symlink() or p.is_file()):
            p.unlink()
    if keep:
        _git(f, "restore", f"--source={snapshot}", "--worktree", "--", ".")
    return {"restored": len(keep), "removed": len(now - keep)}


LISTED = 20_000


def _listed_names(folder: Path) -> list[str]:
    """Tracked files plus untracked files that gitignore does not hide. Outside git, up to LISTED
    files, leaving out hidden folders and installed packages, so a home folder stays quick."""
    p = subprocess.run(["git", "-C", str(folder), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                       capture_output=True, timeout=30)
    if p.returncode == 0:
        names = [n for n in p.stdout.decode("utf-8", "replace").split("\0") if n]
    else:
        names = []
        for dirpath, dirnames, filenames in os.walk(folder):
            dirnames[:] = [d for d in dirnames if d[0] != "." and d != "node_modules"]
            rel = Path(dirpath).relative_to(folder)
            for name in filenames:
                names.append(name if rel == Path(".") else str(rel / name).replace("\\", "/"))
            if len(names) >= LISTED:
                break
    return [n.replace("\\", "/") for n in names if n != ".git" and not n.startswith(".git/")]


def listed(folder: str) -> dict:
    """Files and folders in a project, for the message box `@` picker."""
    f = Path(folder).expanduser().resolve()
    if not f.is_dir():
        raise SystemExit(f"no such folder: {folder}")
    files = sorted(set(_listed_names(f)))
    folders = sorted({"/".join(n.split("/")[:i]) for n in files for i in range(1, n.count("/") + 1)})
    items = [{"path": p, "dir": True} for p in folders] + [{"path": p, "dir": False} for p in files]
    return {"items": items}
