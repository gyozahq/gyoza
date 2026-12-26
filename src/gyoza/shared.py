"""Shares a project's tickets with everyone who can open its repo, through the repo's own remote.

The tickets are one JSON file on a ref of their own, so no branch or commit of the project changes. A sync takes
in what others changed field by field, then sends what changed here. Notes, threads, folders and agents stay on
this Mac. A deleted ticket stays in the shared file as a mark, so it goes for everyone.
Off until the person turns it on for a project."""

from __future__ import annotations

import json
import subprocess
import uuid
from pathlib import Path

from . import git, tickets, workspace

REF = "refs/gyoza/tickets"
FILE = "tickets.json"
FIELDS = ("id", "title", "body", "status", "who", "by", "created")


def me(project: str) -> str:
    """The name teammates see: the one on this person's commits here, else their name in Gyoza."""
    return git._git(project, "config", "user.name", check=False) or workspace.load()["me"]["name"]


def _key(project: str) -> str:
    return str(Path(project).expanduser())


def view(project: str) -> dict:
    """Whether the tickets are shared, who the person is, and who a ticket can go to."""
    project = _key(project)
    names = [me(project)] + [x for t in tickets.all_tickets(project) for x in (t.get("who", ""), t.get("by", ""))]
    names += git._git(project, "log", "-500", "--format=%an", check=False).splitlines()
    where = git._git(project, "remote", "get-url", "origin", check=False)
    return {"on": project in tickets._load().get("shared", {}), "me": names[0], "remote": bool(where),
            "people": [n for n in dict.fromkeys(names) if n and not n.endswith("[bot]")][:30]}


def share(project: str, on: bool) -> dict:
    project = _key(project)
    if on and not git._git(project, "remote", "get-url", "origin", check=False):
        raise SystemExit("This project has no remote named origin, so there is nowhere to share its tickets.")
    with tickets._change() as d:
        shared = d.setdefault("shared", {})
        if on:
            shared.setdefault(project, {})
        else:
            shared.pop(project, None)
    if on:
        sync(project)
    return view(project)


def _theirs(project: str) -> tuple[str, dict]:
    """The remote's commit and tickets, both empty before the first sync."""
    at = git._git(project, "ls-remote", "origin", REF).split("\t")[0]
    if not at:
        return "", {}
    git._git(project, "fetch", "-q", "--no-tags", "origin", at)
    found = json.loads(git._git(project, "show", f"{at}:{FILE}"))
    return at, {uid: t for uid, t in found.items()
                if isinstance(t, dict) and (t.get("deleted") or t.get("status") in tickets.STATES)}


def _merge(base: dict, mine: dict, theirs: dict) -> dict:
    """Each field from the side that changed it. If both did, the text of both is kept, and this Mac's other fields."""
    out = {}
    for f in FIELDS:
        b, m, t = base.get(f, ""), mine.get(f, ""), theirs.get(f, "")
        out[f] = t if m == b else m
        if f == "body" and b != m != t != b and t not in m:
            out[f] = m if m.startswith(t) else f"{m}\n\nAlso written by someone else at the same time:\n{t}"
    return out


def _take(d: dict, project: str, theirs: dict, name: str) -> dict:
    """Puts what others changed into the local tickets, and returns every shared ticket as it is now."""
    base, now = d["shared"][project], {}
    gone = set(d.get("gone", [])) | {uid for uid, t in theirs.items() if t.get("deleted")}
    if gone:
        from .lead import alive

        d["gone"] = sorted(gone)
        # One that a run here is working on leaves once that has finished.
        d["items"] = [t for t in d["items"] if t.get("uid") not in gone or alive(t)]
    here = [t for t in d["items"] if t["project"] == project]
    for t in here:
        t.setdefault("uid", uuid.uuid4().hex)
        t.setdefault("by", name)
    known = {t["uid"]: t for t in here}
    for uid, new in theirs.items():
        if uid in gone:
            continue
        if t := known.get(uid):
            merged = _merge(base.get(uid, {}), t, new)
            if any(merged[f] != t.get(f, "") for f in FIELDS):
                t.update(merged)
            continue
        clash = next((t for t in d["items"] if t["id"] == new["id"]), None)
        if clash and clash["status"] == "doing":
            now[uid] = new  # its number is in use by a run here, so it comes in once that has finished
            continue
        if clash:
            clash["id"] = _next(d, project, theirs)
        d["items"].append({**{f: new.get(f, "") for f in FIELDS}, "uid": uid, "from": new.get("by") or "someone", "project": project,
                           "agent": "", "copy": "", "branch": "", "chat": "", "session": "", "note": "", "model": "",
                           "created": float(new.get("created") or 0), "updated": float(new.get("created") or 0)})
        code, _, n = new["id"].rpartition("-")
        if n.isdigit():
            d["counts"][code] = max(d["counts"].get(code, 0), int(n))
    now |= {t["uid"]: {f: t.get(f, "") for f in FIELDS} for t in d["items"] if t["project"] == project and t.get("uid")}
    return now | {uid: {"deleted": True} for uid in gone if uid in base or uid in theirs}


def _next(d: dict, project: str, theirs: dict) -> str:
    code, taken = tickets._code(project), {t["id"] for t in [*d["items"], *theirs.values()] if "id" in t}
    n = d["counts"].get(code, 0) + 1
    while f"{code}-{n}" in taken:
        n += 1
    d["counts"][code] = n
    return f"{code}-{n}"


def _send(project: str, old: str, now: dict) -> bool:
    """Saves the tickets on the remote, unless someone else saved first."""
    def make(*args: str, text: str) -> str:
        return subprocess.run(["git", "-C", project, "-c", "user.name=Gyoza", "-c", "user.email=tickets@gyoza.invalid", *args],
                              input=text, capture_output=True, text=True, check=True).stdout.strip()
    blob = make("hash-object", "-w", "--stdin", text=json.dumps(now, indent=1, sort_keys=True, ensure_ascii=False))
    commit = make("commit-tree", make("mktree", text=f"100644 blob {blob}\t{FILE}\n"), *(["-p", old] if old else []), text="Tickets\n")
    done = subprocess.run(["git", "-C", project, "push", "-q", "--no-verify", f"--force-with-lease={REF}:{old}", "origin", f"{commit}:{REF}"],
                          capture_output=True, text=True, timeout=120)
    if done.returncode and not any(x in done.stderr for x in ("stale info", "rejected", "cannot lock ref")):
        raise SystemExit(f"Could not share the tickets: {(done.stderr.strip().splitlines() or ['the push failed'])[-1]}")
    return not done.returncode


def sync(project: str) -> dict:
    """One round: take in, then send. Does nothing for a project whose tickets are not shared."""
    project = _key(project)
    for _ in range(5):
        if project not in tickets._load().get("shared", {}):
            return {"on": False}
        old, theirs = _theirs(project)
        with tickets._change() as d:
            now = _take(d, project, theirs, me(project))
        if now == theirs or _send(project, old, now):
            with tickets._change() as d:
                if project in d.get("shared", {}):
                    d["shared"][project] = now
            return {"on": True, "tickets": len(now)}
    raise SystemExit("Others keep changing the tickets. Try again in a moment.")
