"""Risk tiers for changes that wait for review, and a ledger of how reviews went, so the tiers can be tuned.

A tier comes from the size of a change, the paths it touches and whether it changes tests:
high for auth, secrets, payments, CI or migrations, or a very large change; medium for a
mid-sized change or code with no test; low for the rest."""

from __future__ import annotations

import fcntl
import json
import os
import re
import tempfile
import time
from pathlib import Path

TIERS = ("low", "medium", "high")
OUTCOMES = ("merged", "sent back", "reverted")
SMALL = 80  # lines changed up to which a tested change is low risk
LARGE = 600  # lines changed above which any change is high risk
KEEP = 2000  # ledger rows kept
AREAS = {
    "auth": {"auth", "oauth", "login", "logout", "session", "sessions", "password", "passwords", "permissions", "jail"},
    "secrets": {"secret", "secrets", "vault", "keychain", "credential", "credentials"},
    "payments": {"payment", "payments", "billing", "invoice", "invoices", "checkout", "subscription", "subscriptions"},
    "CI": {"ci", "workflows", "workflow", ".github"},
    "migrations": {"migration", "migrations", "migrate", "alembic"},
}
ENV_FILE = re.compile(r"(^|/)\.env(\.|/|$)|(^|/)config/env(/|$)", re.I)
TESTS = re.compile(r"(^|/)(tests?|__tests__|spec)/|(^|/)test_[^/]*$|[._-](test|spec)\.[^/]+$")
DOCS = re.compile(r"\.(md|mdx|txt|rst|png|jpe?g|gif|svg|webp)$|(^|/)(docs?|LICENSE)(/|$)", re.I)


def ledger_file() -> Path:
    return Path.home() / ".gyoza" / "review-ledger.json"


def areas(path: str) -> list[str]:
    """The sensitive areas one path is in, by its folder and file names. Generic token-path names do not count."""
    words = {w for w in re.split(r"[/._-]", path.lower()) if w} | ({".github"} if path.startswith(".github/") else set())
    found = [name for name, names in AREAS.items() if words & names]
    if "secrets" not in found and ENV_FILE.search(path):
        found.append("secrets")
    return found


def tier(files: list[str], added: int, removed: int) -> dict:
    """The tier of one change and the reasons for it."""
    size = added + removed
    code = [f for f in files if not TESTS.search(f) and not DOCS.search(f)]
    hit = sorted({a for f in code for a in areas(f)})
    tested = any(TESTS.search(f) for f in files)
    why = [f"{size} lines"]
    if hit:
        why.append("touches " + ", ".join(hit))
    if code and not tested:
        why.append("no test changed")
    elif tested:
        why.append("tests changed")
    elif files:
        why.append("docs only")
    substantial = bool(code) or tested
    if hit or (substantial and size > LARGE):
        level = "high"
    elif (substantial and size > SMALL) or (code and not tested):
        level = "medium"
    else:
        level = "low"
    return {"tier": level, "why": why}


def of_copy(copy: str) -> dict:
    """The tier of a ticket copy's change against the branch it left."""
    from . import git

    base = git.base(copy)
    added = removed = 0
    files = []
    for line in git._git(copy, "diff", "--numstat", "--merge-base", base, check=False).splitlines():
        parts = line.split("\t", 2)
        if len(parts) == 3:
            added += int(parts[0]) if parts[0].isdigit() else 0
            removed += int(parts[1]) if parts[1].isdigit() else 0
            files.append(parts[2])
    files += git._git(copy, "ls-files", "--others", "--exclude-standard", check=False).splitlines()
    return tier(files, added, removed)


def _key(project: str) -> str:
    return str(Path(project).expanduser().resolve()) if project else ""


def ledger(project: str = "") -> list[dict]:
    try:
        rows = json.loads(ledger_file().read_text())
    except (FileNotFoundError, ValueError, OSError):
        return []
    rows = rows if isinstance(rows, list) else []
    return [r for r in rows if isinstance(r, dict) and (not project or r.get("project") == _key(project))]


def record(project: str, agent: str, outcome: str, level: str = "", ticket: str = "", pr: int = 0) -> None:
    """Adds one review outcome. A ledger that can't be written never stops a review."""
    if outcome not in OUTCOMES:
        return
    row = {"at": time.time(), "project": _key(project), "agent": agent or "unknown", "outcome": outcome,
           "tier": level if level in TIERS else "", **({"ticket": ticket} if ticket else {}), **({"pr": pr} if pr else {})}
    path = ledger_file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.with_suffix(".lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            rows = (ledger() + [row])[-KEEP:]
            with tempfile.NamedTemporaryFile("w", dir=path.parent, prefix="ledger-", suffix=".tmp", delete=False) as tmp:
                tmp.write(json.dumps(rows))
            os.replace(tmp.name, path)
    except OSError:
        pass


def reverts(project: str) -> list[str]:
    """Records merged tickets that a later `Revert "... (ID)"` commit undid. Returns their ids."""
    from . import git

    rows = ledger(project)
    done = {r.get("ticket") for r in rows if r["outcome"] == "reverted"}
    merged = {r["ticket"]: r for r in rows if r["outcome"] == "merged" and r.get("ticket") and r["ticket"] not in done}
    repo = merged and git.main_repo(project)
    if not repo:
        return []
    since = int(min(r["at"] for r in merged.values())) - 60
    subjects = git._git(repo, "log", f"--since={since}", "--format=%s", check=False).splitlines()
    found = [tid for tid, r in merged.items() if any(s.startswith('Revert "') and f"({tid})" in s for s in subjects)]
    for tid in found:
        record(project, merged[tid]["agent"], "reverted", merged[tid]["tier"], tid)
    return found


def summary(project: str = "") -> dict:
    """Counts of each outcome per agent and tier: {agent: {tier: {outcome: n}}}."""
    out: dict = {}
    for r in ledger(project):
        tiers = out.setdefault(r.get("agent") or "unknown", {})
        counts = tiers.setdefault(r.get("tier") or "unknown", dict.fromkeys(OUTCOMES, 0))
        if r.get("outcome") in counts:
            counts[r["outcome"]] += 1
    return out
