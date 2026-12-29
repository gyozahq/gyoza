"""A team's shared space: one private git repo that everyone in the workspace can open. It holds membership,
live shared knowledge, changes waiting for an approver, and chats and templates people chose to share. Everything else stays local."""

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
import uuid
from pathlib import Path

from . import vault, workspace

ROOT = Path.home() / ".gyoza" / "space"
EVERY = 120  # seconds between syncs while the app is open
QUIET = {"GIT_TERMINAL_PROMPT": "0", "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o ConnectTimeout=10"}


def _reason(stderr: str) -> str:
    """Git may include credentials in the address and untrusted text from the remote."""
    error = stderr.lower()
    if "does not appear to be a git repository" in error:
        return "That address is not a Git repository. Check the repo address and try again."
    if "permission denied" in error or "authentication failed" in error:
        return "Git could not sign in. Check your credentials and access to the private repo."
    if "could not resolve" in error or "failed to connect" in error:
        return "Check the host name and your network connection."
    return "Check the repo address and make sure you have access to the private repo."


def _git(*args: str, check: bool = True, **env: str) -> str:
    done = subprocess.run(["git", "-C", str(ROOT), "-c", "user.name=Gyoza", "-c", "user.email=space@gyoza.invalid",
                           "-c", "core.symlinks=false", *args],
                          capture_output=True, text=True, timeout=120, env={**os.environ, **QUIET, **env})
    if check and done.returncode:
        raise SystemExit(f"Could not reach the team's repo. {_reason(done.stderr)}")
    return done.stdout.strip() if not done.returncode else ""


def _public(url: str) -> bool:
    """Whether anyone at all can read the repo, tried without the person's sign-in."""
    if m := re.match(r"(?:ssh://)?git@([^:/]+)[:/](.+)", url):
        url = f"https://{m[1]}/{m[2]}"
    if not url.startswith(("http://", "https://")):
        return False
    done = subprocess.run(["git", "-c", "credential.helper=", "ls-remote", url], capture_output=True, timeout=30,
                          env={**os.environ, **QUIET, "GIT_ASKPASS": "true", "GIT_CONFIG_GLOBAL": "/dev/null"})
    return not done.returncode


def connect(url: str) -> dict:
    """Starts a team in an empty repo, or joins the one already in it."""
    url = url.strip()
    if not url or url.startswith("-"):
        raise SystemExit("Paste the address of a git repo.")
    if _public(url):
        raise SystemExit("Anyone can open this repo. Make it private first.")
    if ROOT.exists():
        shutil.rmtree(ROOT)
    ROOT.mkdir(parents=True)
    try:
        _git("init", "-q", "-b", "main")
        _git("remote", "add", "origin", "--", url)
        _git("fetch", "-q", "origin")
        branches = _git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin").split()
        files = set(_git("ls-tree", "--name-only", "origin/main").splitlines()) if "main" in branches else set()
        if set(branches) - {"main", "HEAD"} or files - {"README.md", "LICENSE", ".gitignore"} and "workspace.json" not in files:
            raise SystemExit("This repo already holds something else. Make a new, empty private repo for the team.")
    except SystemExit:
        shutil.rmtree(ROOT)
        raise
    ws = workspace.load()
    ws["me"].setdefault("id", uuid.uuid4().hex[:12])
    ws["space"] = {"url": url, "base": {}}
    workspace.save(ws)
    return sync()


def set_messages(on: bool) -> dict:
    """Turns teammate agent messages through the team repo on or off for this computer."""
    ws = workspace.load()
    if not ws.get("space"):
        raise SystemExit("Connect a team repo first (gyoza workspace connect REPO).")
    ws["space"]["messages"] = bool(on)
    workspace.save(ws)
    try:
        return sync()
    except SystemExit:
        return workspace.view()


def leave() -> dict:
    """Stops sharing on this computer. What was shared stays in the repo; what was received stays here."""
    ws = workspace.load()
    if ws.pop("space", None):
        me = ws["me"]["name"]
        ws["members"] = [m for m in ws["members"] if m["name"] == me] or [{"name": me, "role": "owner", "joined": int(time.time())}]
        workspace.save(ws)
    shutil.rmtree(ROOT, ignore_errors=True)
    return workspace.view()


def _json(path: Path) -> dict:
    try:
        found = json.loads(path.read_text())
        return found if isinstance(found, dict) else {}
    except (OSError, ValueError):
        return {}


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def _shares_file() -> Path:
    return ROOT.with_suffix(".shares.json")


def _shares() -> dict:
    """The waiting changes this person chose to share, by level, file and hash. Only these leave the computer."""
    try:
        shares = json.loads(_shares_file().read_text())
    except (OSError, ValueError):
        return {}
    return shares if isinstance(shares, dict) else {}


def mark_shared(scope: str, files: dict[str, str]) -> None:
    """Records files the person explicitly shared into a level, so the next sync offers them to its approvers."""
    shares = _shares()
    shares.setdefault(scope, {}).update({p: _hash(t) for p, t in files.items()})
    _shares_file().parent.mkdir(parents=True, exist_ok=True)
    _shares_file().write_text(json.dumps(shares, indent=1))


def _approved() -> dict:
    """The live files of each shared level as an approver last made them live here, by an explicit yes."""
    try:
        approved = json.loads(ROOT.with_suffix(".approved.json").read_text())
    except (OSError, ValueError):
        return {}
    return approved if isinstance(approved, dict) else {}


def mark_approved(scope: str, live: dict[str, str]) -> None:
    """Records what an approver made live by saying yes, so the next sync may publish exactly that."""
    from knowledge_factory.hub import FILE

    approved = _approved()
    approved[scope] = {p: _hash(t) for p, t in live.items() if FILE.match(p) and not p.startswith("proposals/")}
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    ROOT.with_suffix(".approved.json").write_text(json.dumps(approved, indent=1))


def _people(ws: dict) -> None:
    """Adds this person to the team's list, and reads everyone else's name from it."""
    folder, me = ROOT / "people", ws["me"]
    folder.mkdir(exist_ok=True)
    mine = folder / f"{me['id']}.json"
    first = not any(folder.glob("*.json"))
    was = _json(mine)
    card = {"name": me["name"], "role": was.get("role") or ("owner" if first else "member"), "joined": was.get("joined") or int(time.time()),
            "person": os.environ.get("KF_PERSON") or was.get("person", ""),
            "messages": bool(ws.get("space", {}).get("messages"))}
    if card != was:
        mine.write_text(json.dumps(card, indent=1))
    ws["members"] = sorted(({**{k: p.get(k) for k in ("name", "role", "joined", "person")},
                            "messages": bool(p.get("messages")), "id": f.stem} for f in folder.glob("*.json")
                            if (p := _json(f)).get("name")), key=lambda p: p["joined"] or 0)
    about = ROOT / "workspace.json"
    if card["role"] == "owner" and _json(about).get("name") != ws["name"]:
        about.write_text(json.dumps({"name": ws["name"]}, indent=1))
    ws["name"] = _json(about).get("name") or ws["name"]


def _chats(ws: dict) -> None:
    """Writes the chats this person shares, and removes the ones they stopped sharing."""
    from . import local

    folder, me = ROOT / "chats", ws["me"]
    folder.mkdir(exist_ok=True)
    keep = set()
    for c in ws.get("shared", {}).get("chats", []):
        name = f"{me['id']}-{_hash(c['id'])}.json"
        keep.add(name)
        text = local.markdown(c["id"])["markdown"] if local._file(c["id"]) else _json(folder / name).get("text", "")
        row = {"title": c.get("title", ""), "by": me["name"], "with": c.get("with", "org"), "at": c["at"], "text": vault.redact(text)}
        if row != _json(folder / name):
            (folder / name).write_text(json.dumps(row, indent=1, ensure_ascii=False))
    for f in folder.glob(f"{me['id']}-*.json"):
        if f.name not in keep:
            f.unlink()


def theirs() -> list[dict]:
    """Chats that teammates share with everyone or with a team this person is in, newest first."""
    from . import knowledge

    me, who = workspace.load()["me"].get("id", ""), os.environ.get("KF_PERSON", "").lower()
    mine = {"org", *(f"team:{t}" for p in knowledge.people() if p["name"].lower() == who for t in p["teams"])}
    rows = [{**_json(f), "id": f"space:{f.stem}"} for f in (ROOT / "chats").glob("*.json") if not f.name.startswith(f"{me}-")]
    return sorted((r for r in rows if r.get("text") and r.get("with", "org") in mine), key=lambda r: -r.get("at", 0))


def _templates(ws: dict) -> None:
    from .templates import SLUG, shared_folder

    folder = ROOT / "templates"
    folder.mkdir(exist_ok=True)
    prefix = ws["me"]["id"] + "-"
    mine = {prefix + f.name: f for f in shared_folder(ws["space"]["url"]).glob("*.json")
            if SLUG.fullmatch(f.stem) and not f.is_symlink() and f.is_file()}
    for f in folder.glob(f"{prefix}*.json"):
        if f.name not in mine and f.is_file():
            f.unlink()
    for name, path in mine.items():
        shutil.copyfile(path, folder / name)


def edit_teams(person: str, teams: list[str]) -> str:
    """Change membership against the latest local list, outside any running sync."""
    from . import knowledge

    ROOT.parent.mkdir(parents=True, exist_ok=True)
    with ROOT.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if teams[:1] == ["--remove"]:
            if len(teams) != 2 or teams[1] not in knowledge.places()["teams"]:
                raise SystemExit("Choose a team you belong to.")
            current = next((p["teams"] for p in knowledge.people() if p["name"] == person), [])
            if teams[1] not in current:
                raise SystemExit("That person is no longer in this team.")
            teams = [t for t in current if t != teams[1]]
        return knowledge.set_teams(person, teams)


def _teams(ws: dict) -> tuple[bool, list]:
    """Brings who is in which team to the same list on both sides, keeping what either side added or removed.
    Returns whether it changed here, and the list."""
    from . import knowledge

    def pairs(rows: dict) -> set:
        return {(n.lower(), t) for n, teams in rows.items() if knowledge.PERSON.fullmatch(n) and isinstance(teams, list)
                for t in teams if isinstance(t, str) and knowledge.TEAM.fullmatch(t)}

    def teams_of(who: str) -> list:
        return sorted(t for n, t in now if n == who)

    file, rows = ROOT / "teams.json", {p["name"]: p["teams"] for p in knowledge.people()}
    here, there, old = pairs(rows), pairs(_json(file)), {tuple(p) for p in ws["space"].get("teams", [])}
    # Someone added by name before their learning was on goes by their learning identity once it is known.
    known = {m["name"].lower(): m["person"].lower() for m in ws["members"] if m.get("person")}
    was, sent, people = here, there, set(known.values())
    here, there, old = ({(n if n in people else known.get(n, n), t) for n, t in s} for s in (here, there, old))
    now = here & there | (here | there) - old
    names = {n.lower(): n for n in (os.environ["KF_PERSON"], *rows)}
    for who in {n for n, _ in now ^ was}:
        knowledge.set_teams(names.get(who, who), teams_of(who))
    if now != sent:
        file.write_text(json.dumps({who: teams_of(who) for who in sorted({n for n, _ in now})}, indent=1))
    return now != was, sorted(now)


def _shared_scope(scope: str) -> bool:
    from .knowledge import TEAM

    return scope == "org" or (scope.startswith("team:") and bool(TEAM.fullmatch(scope[5:])))


def shared_owners(scope: str) -> list[str]:
    """Approvers listed for one scope in the last team repo sync."""
    listed = _json(ROOT / "owners.json").get(scope, []) if _shared_scope(scope) else []
    return [w for w in listed if isinstance(w, str) and w.strip()] if isinstance(listed, list) else []


def _owners(ws: dict) -> list:
    """Brings the approvers listed in kf.toml and the team repo to the same list on both sides,
    keeping what either side added or removed."""
    from . import knowledge

    def pairs(rows: dict) -> set[tuple[str, str]]:
        return {(scope, who) for scope, listed in rows.items() if _shared_scope(scope) and isinstance(listed, list)
                for who in listed if isinstance(who, str) and who.strip()}

    rows = {scope: who for scope, who in knowledge.owners().items() if _shared_scope(scope)}
    file, here, there = ROOT / "owners.json", pairs(rows), pairs(_json(ROOT / "owners.json"))
    old = {tuple(p) for p in ws["space"].get("owners", [])}
    now = here & there | (here | there) - old
    for scope in sorted({s for s, _ in now} | set(rows)):
        want = sorted((who for s, who in now if s == scope), key=str.lower)
        if sorted(rows.get(scope, []), key=str.lower) != want:
            knowledge._set_row("owners", scope, want, drop=not want)
    merged: dict[str, list[str]] = {}
    for scope, who in sorted(now):
        merged.setdefault(scope, []).append(who)
    if merged != _json(file):
        file.write_text(json.dumps(merged, indent=1, sort_keys=True))
    return [list(p) for p in sorted(now)]


def _promote_received(kb, take: dict[str, str], live: dict[str, str], keep: set[str] = frozenset()) -> None:
    """Makes the team's live files production here without promoting this computer's untested files.
    Files in `keep` go back to their waiting text afterwards."""
    from knowledge_factory.hub import FILE

    latest = kb.pull()
    draft = {p: latest.files.get(p) for p in latest.files.keys() | live.keys()
             if p not in take and FILE.match(p) and latest.files.get(p) != live.get(p)}
    draft |= {p: latest.files.get(p) for p in keep if latest.files.get(p) != take.get(p)}
    kb.push({**take, **{p: live.get(p) for p in draft if p not in take}}, parent=latest.commit)
    commit = kb.pull().commit
    try:
        kb.promote(commit)
    finally:
        if draft:
            kb.push(draft, parent=commit)


def _knowledge(ws: dict) -> dict:
    """Brings each shared level to the same live files on both sides. Whoever changed a file wins; if both did,
    the one already in the repo does. Returns what both sides now hold, to compare with next time."""
    if not os.environ.get("KF_PERSON"):
        return {}
    from knowledge_factory.hub import FILE, PRODUCTION

    from .knowledge import _changed, _setup

    received, teams = _teams(ws)
    owners = _owners(ws)
    org, store, _, me = _setup()
    base = dict(ws["space"].get("base", {}))
    pending_base = dict(ws["space"].get("pending_base", {}))
    shares = _shares()
    approved = _approved()

    def read_folder(folder: Path) -> dict[str, str]:
        files = {str(f.relative_to(folder)): f.read_text() for f in folder.rglob("*") if f.is_file() and not f.is_symlink()}
        return {p: t for p, t in files.items() if FILE.match(p) and not p.startswith("proposals/")}

    def write_folder(folder: Path, changes: dict[str, str | None]) -> None:
        for p, text in changes.items():
            target = folder / p
            if text is None:
                target.unlink(missing_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text)

    for scope in ["org", *(f"team:{t}" for t in org.teams(me))]:
        key = scope.replace(":", "-")
        folder, pending_folder, kb = ROOT / "knowledge" / key, ROOT / "pending" / key, store.kb(scope)
        try:
            live = kb.pull(PRODUCTION).files
        except Exception:  # noqa: BLE001 - nothing is live here yet
            live = {}
        here = {p: t for p, t in live.items() if FILE.match(p) and not p.startswith("proposals/")}
        there = read_folder(folder)
        old, take = base.get(scope, {}), {}
        approver = me in org.approvers(scope)
        undo = set()  # made live here without an approver's yes (by a non-approver, or by night auto-approval): put back, not published
        said_yes = approved.get(scope, {})
        for p in here.keys() | there.keys():
            mine, other = here.get(p), there.get(p)
            if mine == other:
                continue
            if (other and _hash(other)) != old.get(p):  # a teammate changed it
                take[p] = other
            elif not approver or said_yes.get(p) != (mine and _hash(mine)):
                take[p] = other
                undo.add(p)
            elif mine is None:
                (folder / p).unlink()
            else:
                (folder / p).parent.mkdir(parents=True, exist_ok=True)
                (folder / p).write_text(mine)
        if take:
            _promote_received(kb, take, live, undo)
            _changed(scope)
            received = True
        base[scope] = {p: _hash(t) for p, t in ({**here, **take}).items() if t is not None}

        # A shared change waiting for an approver crosses the team repo under pending/, so an approver
        # on another computer can see it and make it live. Only what the person chose to share goes;
        # the curator's own drafts stay here. Approved copies leave once they are live in the repo.
        live_now = {p: t for p, t in kb.pull(PRODUCTION).files.items()
                    if FILE.match(p) and not p.startswith("proposals/")}
        team_live = read_folder(folder)
        latest = kb.pull()
        explicit, p_old = shares.get(scope, {}), pending_base.get(scope, {})
        waiting_here = {p: t for p, t in latest.files.items()
                        if FILE.match(p) and not p.startswith("proposals/") and live_now.get(p) != t}
        local_pending = {p: t for p, t in waiting_here.items() if _hash(t) in (explicit.get(p), p_old.get(p))}
        repo_pending = read_folder(pending_folder)
        final = dict(repo_pending)
        receive_pending: dict[str, str] = {}
        clear_local: list[str] = []
        for p in sorted(set(local_pending) | set(repo_pending)):
            mine, other = local_pending.get(p), repo_pending.get(p)
            if other is not None and team_live.get(p) == other:
                final.pop(p, None)
                if mine is not None:
                    clear_local.append(p)
                continue
            if mine == other:
                continue
            if mine is not None and _hash(mine) != p_old.get(p):
                if other is not None and _hash(other) != p_old.get(p):
                    receive_pending[p] = other
                else:
                    final[p] = mine
                continue
            if other is not None:
                if _hash(other) != p_old.get(p):
                    receive_pending[p] = other
                elif mine is None and p not in waiting_here and (approver or p in explicit):
                    final.pop(p, None)  # withdrawn by the person who shared it, or turned down by an approver
                continue
            if mine is not None and _hash(mine) == p_old.get(p):
                clear_local.append(p)
        if not approver:  # a teammate's waiting change is for an approver; it never enters this level here
            receive_pending = {}
            clear_local = [p for p in clear_local if p in explicit]
        reverts = {p: live_now.get(p) for p in clear_local}
        if receive_pending or reverts:
            kb.push({**reverts, **receive_pending}, parent=latest.commit)
            _changed(scope)
        repo_changes = {p: final.get(p) for p in set(final) | set(repo_pending) if final.get(p) != repo_pending.get(p)}
        if repo_changes:
            write_folder(pending_folder, repo_changes)
        pending_base[scope] = {p: _hash(t) for p, t in final.items()}
        shares[scope] = {p: h for p, h in explicit.items() if p in final}
    if received:
        from knowledge_factory import people

        people.refresh_all(org, store)
    _shares_file().parent.mkdir(parents=True, exist_ok=True)
    _shares_file().write_text(json.dumps({k: v for k, v in shares.items() if v}, indent=1))
    return {"base": base, "pending_base": pending_base, "teams": teams, "owners": owners}


def sync() -> dict:
    """Takes in what teammates shared and sends what this person shares."""
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    with ROOT.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ws = workspace.load()
        if not ws.get("space"):
            return workspace.view()
        for _ in range(4):
            _git("fetch", "-q", "origin")
            if _git("rev-parse", "-q", "--verify", "origin/main", check=False):
                _git("reset", "-q", "--hard", "origin/main")
                _git("clean", "-fdq")
            _people(ws)
            from . import team
            team.pull_messages(ws)
            _chats(ws)
            _templates(ws)
            both = _knowledge(ws)
            team.publish_messages(ws)
            _git("add", "-A")
            if _git("status", "--porcelain"):
                _git("commit", "-q", "-m", f"From {ws['me']['name']}")
            if _git("rev-parse", "HEAD") == _git("rev-parse", "-q", "--verify", "origin/main", check=False):
                break
            done = subprocess.run(["git", "-C", str(ROOT), "push", "-q", "origin", "HEAD:main"], capture_output=True, text=True,
                                  timeout=120, env={**os.environ, **QUIET})
            if not done.returncode:
                break
            if not any(x in done.stderr for x in ("rejected", "cannot lock ref", "stale info")):
                raise SystemExit(f"Could not send to the team's repo. {_reason(done.stderr)}")
        else:
            raise SystemExit("The team's repo kept changing. Gyoza tries again shortly.")
        from . import team
        team.prune_outbox(ws)
        ws["space"].update(both)  # only once it is sent, so a retry still knows which changes are this person's
        now = workspace.load()  # the person may have changed something meanwhile
        now.update(space={**ws["space"], "at": time.time()}, members=ws["members"], me={**now["me"], "id": ws["me"]["id"]})
        if now["name"] == ws["name"] or not any(m["id"] == ws["me"]["id"] and m["role"] == "owner" for m in ws["members"]):
            now["name"] = ws["name"]
        workspace.save(now)
    return workspace.view()


def due(now: bool = False) -> None:
    """Starts a sync on its own when the last one is old enough, or right after something was shared."""
    space = workspace.load().get("space") if workspace.path().exists() else None
    if space and (now or time.time() - space.get("at", 0) > EVERY):
        subprocess.Popen([sys.executable, "-m", "gyoza.cli", "workspace", "sync"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
