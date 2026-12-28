"""Looks for private details in the commits a push would send."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from knowledge_factory.importer import SECRETS

from . import vault
from .git import _git

# A value typed into the code, with letters and digits, not an expression that reads it from somewhere.
TYPED = re.compile(r"""(?=.*[A-Za-z])(?=.*\d)(?:(["'`])[^"'`\s]{8,}\1|[\w+/=!@#%^&*.:~-]{8,})[,;)\]}]*""")
REFERENCE = re.compile(
    r"""["'`]?(?:\$[\w.]+|\$?\{[^}]+\}|<[^>]+>)["'`]?[,;)\]}]*"""
    r"""|(?:(?:process\.)?env\.\w+|[a-z_]\w*_(?:token|password|passwd|secret|api_key))[,;)\]}]*""", re.I)
STANDALONE = re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")


def _key(line: str) -> bool:
    if STANDALONE.search(line):
        return True
    line = line.replace("\0", " ")
    at = 0
    while m := SECRETS.search(line, at):
        if m[2]:  # a `name = value` hit
            value = re.split("[:=]", m[0], maxsplit=1)[1].strip()
            if TYPED.fullmatch(value) and not REFERENCE.fullmatch(value):
                return True
        elif not line[:m.start()][-1:].isalnum():  # "task-..." is not an "sk-..." key
            return True
        at = m.start() + 1
    return False


def found(repo: str | Path, tip: str = "HEAD", base: str = "") -> list[str]:
    """Where the commits up to `tip` hold a key, a vault value, the person's home folder or their git email. It reads
    the commits not in `base`, or else not on the remote a push goes to."""
    if not base:
        branch = _git(repo, "symbolic-ref", "-q", "HEAD", check=False)
        remote = branch and _git(repo, "for-each-ref", "--format=%(push:remotename)", branch)
    p = subprocess.run(
        ["git", "-C", str(repo), "-c", "core.quotePath=false", "log", "-p", "--text", "--root", "--diff-merges=dense-combined",
         "--unified=0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature", "--src-prefix=a/",
         "--dst-prefix=b/", "--format=%x00%h%n%B%x00", tip, "--not", base or f"--remotes={remote or 'origin'}", "--"],
        capture_output=True, encoding="utf-8", errors="replace", timeout=120)
    if p.returncode:
        raise SystemExit(f"Could not check for private details: {p.stderr.strip()}")
    rules = [("key or token", _key)]
    rules += [(f"vault value {key.rsplit(':', 1)[1]}", lambda line, v=value: v in line) for key, value in vault.values().items()]
    if len(Path.home().parts) > 2:  # "/root" names nobody
        rules.append(("home folder path", re.compile(re.escape(str(Path.home())) + r"(?![\w-])").search))
    email = _git(repo, "config", "user.email", check=False)
    if email and "noreply" not in email.lower():
        rules.append(("your email", re.compile(rf"(?<![\w.+-]){re.escape(email)}(?![\w-]|\.\w)", re.I).search))

    hits = []

    def scan(line: str, where: str, commit: str) -> None:
        hits.extend(f"{where} ({kind}, commit {commit})" for kind, test in rules if test(line))

    # A patch can contain NUL bytes, but its lines start with diff markers.
    parts = re.split(r"^\0([0-9a-f]+\n[^\0]*)\0", p.stdout, flags=re.M)[1:]
    for head, patch in zip(parts[::2], parts[1::2]):
        commit, *message = head.split("\n")
        for n, line in enumerate(message, 1):
            if not line.startswith("Signed-off-by:"):  # repeats the commit's author
                scan(line, f"commit message line {n}", commit)
        path, number, marks = "", 0, 0
        for line in patch.split("\n"):
            if line.startswith("diff "):
                marks = 0
            elif hunk := re.match(r"(@@+) .*?\+(\d+)", line):
                marks, number = len(hunk[1]) - 1, int(hunk[2])  # one +/- column for each parent
            elif not marks:
                path = line[6:].rstrip("\t") if line.startswith("+++ b/") else path
            elif "-" not in line[:marks] and not line.startswith("\\"):
                if line[:marks] == "+" * marks:
                    scan(line[marks:], f"{path}:{number}", commit)
                number += 1
    return hits
