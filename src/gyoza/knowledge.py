"""What the app shows about knowledge: every level the person reads as its files and memory, export and
import of those levels as a plain folder, and activity over time for the charts.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

CACHE = Path.home() / ".gyoza" / "metrics.json"
STALE = 6 * 3600  # weekly numbers take minutes to read from LangSmith, so they refresh in the background


def _label(scope: str) -> str:
    if scope == "org":
        return "Team"
    if scope.startswith("team:"):
        return f"Team: {scope[5:]}"
    if scope.startswith("person:"):
        return "You"
    if scope.startswith("project:"):
        return f"Project: {scope[8:]}"
    name = scope.split(":", 1)[1]
    return {"claude-code": "Claude Code", "codex": "Codex"}.get(name.split("-", 2)[-1], f"Agent: {name}")


def _kind(path: str) -> str:
    if path == "goals.md":
        return "goals"
    if path.startswith("domain/"):
        return "domain"
    return "skills"


def _lines(content: str) -> int:
    """How many lines a file has. An empty file is 0."""
    if not content:
        return 0
    return content.count("\n") + (0 if content.endswith("\n") else 1)


def _agents(scope: str) -> list[str]:
    """Who reads this level, in the names the app uses."""
    if scope.startswith("agent:"):
        name = scope.split(":", 1)[1]
        if name.endswith("codex"):
            return ["Codex"]
        if name.endswith("claude-code"):
            return ["Claude Code"]
        return ["This agent"]
    if scope.startswith("project:"):
        return ["Agents in this project"]
    return ["Claude Code", "Codex"]


def loads(scope: str, path: str) -> dict:
    """Which agents read a knowledge file, and whether they always load it or only when a task needs it."""
    always = path in ("goals.md", "skills/standard-work/SKILL.md")
    return {"agents": _agents(scope), "when": "always" if always else "needed"}


def memory_loads(scope: str) -> dict:
    """Preferences and new notes go into instructions. Facts and past sessions are recalled when a task needs them."""
    return {"agents": _agents(scope), "when": "mixed",
            "always": "preferences and new notes", "needed": "facts and past sessions"}


def _file(scope: str, item: dict) -> dict:
    content = item.get("content") or ""
    return {**item, "lines": _lines(content), "loads": loads(scope, item["path"])}


def _prod(store, scope: str):
    from knowledge_factory.hub import PRODUCTION, Snapshot

    try:
        return store.kb(scope).pull(PRODUCTION)
    except Exception:  # noqa: BLE001 - no production tag yet
        return Snapshot(None, {})


def file_changes(store, scope: str, paths: list[str]) -> list[dict]:
    """Each waiting file as the live text and the text waiting to replace it."""
    latest, prod = store.kb(scope).pull(), _prod(store, scope)
    return [{"path": p, "before": prod.files.get(p) or "", "after": latest.files.get(p) or ""}
            for p in paths if not p.startswith("proposals/")]


def memory_md(label: str, mem: dict) -> str:
    """One level's memory as a page a person can read."""
    p = mem.get("profile") or {}
    parts = [("Preferences", p.get("preferences") or []), ("Context", p.get("context") or []),
             ("Facts", [f["content"] for f in mem.get("facts") or []]),
             ("Past sessions", [f"{e['situation']} Tried: {e['tried']} Result: {e['outcome']}" for e in mem.get("episodes") or []]),
             ("Notes not yet folded in", [n["text"] for n in mem.get("notes") or []])]
    body = [f"## {name}\n\n" + "\n".join(f"- {x}" for x in rows) for name, rows in parts if rows]
    return f"# Memory: {label}\n\n" + ("\n\n".join(body) if body else "Nothing remembered at this level yet.") + "\n"


def _setup():
    from knowledge_factory.config import load_org
    from knowledge_factory.hub import Store, make_client
    from knowledge_factory.traces import pseudonym

    who = os.environ.get("KF_PERSON", "")
    if not who:
        raise SystemExit("Learning is off. Turn it on in Settings.")
    org = load_org()
    # one client for every level, so they share connections; these commands only use the hub, never tracing
    return org, Store(org.hub_prefix, make_client(auto_batch_tracing=False)), who, pseudonym(who)


def turn_on(email: str = "", key: str = "", endpoint: str = "") -> list[str]:
    """Turns learning on, as `gyoza setup --nightly` does. With no key, everything stays on this computer.
    Returns each step that did not work, with its command."""
    import getpass

    from knowledge_factory.setup import setup
    from langsmith import Client

    from . import chat
    from .cli import daytime, setup_link
    from .host import cron_missing

    email, key, endpoint = email.strip(), key.strip(), endpoint.strip() or "https://api.smith.langchain.com"
    if key:
        if "@" not in email:
            raise SystemExit("Give your email with the LangSmith key.")
        try:
            next(iter(Client(api_url=endpoint, api_key=key, auto_batch_tracing=False).list_projects(limit=1)), None)
        except Exception as e:  # noqa: BLE001 - a wrong key, a wrong address or no network
            raise SystemExit("LangSmith did not accept that key. Check the key, the address and your connection.") from e
    elif os.environ.get("LANGSMITH_API_KEY"):
        raise SystemExit("Learning already uses your LangSmith account.")
    email = email or getpass.getuser()
    os.environ["PATH"] = chat._env()["PATH"]  # an app opened from the Dock starts without the person's own folders
    if not any(shutil.which(tool) for tool in ("claude", "codex")):
        raise SystemExit("Connect Claude Code or Codex first. Gyoza learns with your own plan.")
    setup_link()
    log = setup(email, key, endpoint, run_nightly=not cron_missing())
    daytime(dry=False)
    # A failure line follows the "$ command" it belongs to.
    return [f"{command.removeprefix('$ ')} {line.strip()}" for command, line in zip(log, log[1:]) if "(failed:" in line]


def turn_off() -> str:
    """Turns learning off: takes its settings out of kf.toml and stops the jobs that learn."""
    from knowledge_factory.config import config_path
    from knowledge_factory.setup import set_env

    path = config_path()
    if path.exists():
        path.write_text(set_env(path.read_text(), {}, drop=("KF_PERSON", "KF_TRACE_PERSON")))
    if sys.platform == "darwin":
        folder = Path.home() / "Library" / "LaunchAgents"
        for name in ("com.knowledge-factory.nightly", "dev.gyoza.daytime"):
            plist = folder / f"{name}.plist"
            if plist.exists():
                subprocess.run(["launchctl", "unload", str(plist)], capture_output=True, check=False)
                plist.unlink()
    elif shutil.which("crontab"):
        cur = subprocess.run(["crontab", "-l"], capture_output=True, text=True, check=False).stdout
        keep = "".join(ln + "\n" for ln in cur.splitlines() if "kf run" not in ln and "# gyoza daytime" not in ln)
        if keep != cur:
            subprocess.run(["crontab", "-"], input=keep, text=True, check=False)
    return "Learning is off."


def normalize_synced(agent: list[str] | None = None) -> None:
    """Earlier versions saved the synced folder list as a list; the factory now expects one entry per folder."""
    from knowledge_factory.config import HOME
    from knowledge_factory.traces import pseudonym

    path = HOME / "synced.json"
    if not path.exists():
        return
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return
    if not isinstance(data, list):
        return
    who = os.environ.get("KF_PERSON", "")
    if not who:
        return
    kind = {"claude": "claude-code"}.get((agent or [""])[0], (agent or [""])[0] or "agents")
    folders = {str(Path(folder).expanduser().resolve()): [pseudonym(who), kind] for folder in data if isinstance(folder, str) and folder}
    path.write_text(json.dumps(folders, indent=1))


LEVEL_TTL = 60
EMPTY_TTL = 6 * 3600


def _changed(scope: str) -> None:
    """Forgets the saved copy of one level, so the next look shows what was just written."""
    import fcntl

    for path in (CACHE.parent / "levels").glob("*.json"):
        with path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            cache = json.loads(path.read_text())
            if cache["rows"].pop(scope, None):
                cache["until"].pop(scope, None)
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(cache))
                tmp.replace(path)


def _folders() -> list[str]:
    from knowledge_factory.config import HOME

    from .local import COPIES, TEMP

    try:
        synced = json.loads((HOME / "synced.json").read_text())
    except (OSError, ValueError):
        return []
    skip = (COPIES.resolve(), *TEMP, Path("/var/tmp"), Path("/private/var/tmp"))
    folders = {Path(folder).expanduser().resolve() for folder in synced if folder}
    return sorted(str(p) for p in folders if p.is_dir() and not any(p.is_relative_to(root) for root in skip))


def _sources(scope: str) -> dict[str, list[str]]:
    """Per file of a level, the chats it was learned from, newest first."""
    from knowledge_factory.config import HOME

    log = HOME / "learned.jsonl"
    out: dict[str, list[str]] = {}
    for line in reversed(log.read_text().splitlines() if log.exists() else []):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        if d.get("scope") == scope:
            seen = out.setdefault(d.get("item", ""), [])
            seen += [c for c in d.get("evidence") or [] if c not in seen]
    return out


def _level(scope, latest, prod, mem):
    from knowledge_factory.views import _about

    label = _label(scope)
    files, sources = [], _sources(scope)
    for path, content in sorted(latest.files.items()):
        if path.startswith("proposals/"):
            continue
        tested = prod is None or prod.files.get(path) == content
        files.append(_file(scope, {"path": path, "status": "production" if tested else "untested",
                                   "about": "" if prod is None else _about(path, content), "content": content,
                                   "chats": sources.get(path, [])}))
    mem = {"profile": mem.get("profile") or {}, **{k: mem.get(k) or [] for k in ("facts", "episodes", "notes")}}
    raw = json.dumps(mem, indent=1)
    return {"scope": scope, "label": label, "files": files, "memory": mem, "memory_md": memory_md(label, mem),
            "memory_file": {"path": "memory.json", "lines": _lines(raw), "loads": memory_loads(scope), "content": raw}}


def _refresh_levels(store, scopes, cache):
    from knowledge_factory.hub import PRODUCTION

    def files(scope):
        kb = store.kb(scope)
        latest = kb.pull()
        if scope.startswith("agent:"):
            return latest, None
        return latest, kb.pull(PRODUCTION) if latest.commit else latest

    now = time.time()
    rows = cache["rows"]
    with ThreadPoolExecutor(16) as pool:
        pending = {s: (pool.submit(files, s), pool.submit(store.mem(s).load))
                   for s in scopes if cache["until"].get(s, 0) <= now}
        for scope, (kb, memory) in pending.items():
            cache["until"][scope] = now + LEVEL_TTL
            try:
                latest, prod = kb.result()
            except Exception:
                if scope not in rows:
                    raise
                continue
            try:
                mem = memory.result()
            except Exception:  # A failed memory read never proves the level is empty.
                if scope not in rows:
                    rows[scope] = _level(scope, latest, prod, {})
                continue
            row = rows[scope] = _level(scope, latest, prod, mem)
            mem = row["memory"]
            if not (row["files"] or any(mem["profile"].values()) or mem["facts"] or mem["episodes"] or mem["notes"]):
                cache["until"][scope] = now + EMPTY_TTL


def _schedule_levels(path, agent_names):
    import fcntl

    try:
        with path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # The child inherits the lock until it has replaced the file.
            subprocess.Popen([sys.executable, "-m", "gyoza.knowledge", "levels", *agent_names],
                             pass_fds=(lock.fileno(),), start_new_session=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:  # Another window is refreshing, or we cannot start a worker.
        pass



def levels(agent_names: list[str], *, _worker=False) -> list[dict]:
    """Show saved levels immediately. One process refreshes due levels for all windows."""
    import fcntl

    from knowledge_factory.hub import project_of

    if not os.environ.get("KF_PERSON"):
        return []
    org, store, who, me = _setup()
    base = org.scopes_of(me) + [org.scopes_of(me, name)[-1] for name in agent_names]
    key = hashlib.sha256(json.dumps([org.hub_prefix, who, base]).encode()).hexdigest()
    path = CACHE.parent / "levels" / f"{key}.json"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    folders = _folders()

    def read():
        try:
            data = json.loads(path.read_text())
            if all(isinstance(data.get(k), dict) for k in ("projects", "rows", "until")):
                return data
        except (OSError, ValueError, AttributeError):
            pass
        return {"projects": {}, "rows": {}, "until": {}}

    def visible(data):
        projects = {data["projects"].get(f) for f in folders}
        return list(dict.fromkeys(base + sorted(f"project:{p}" for p in projects if p)))

    cache = read()
    scopes = visible(cache)
    stale = set(folders) != cache["projects"].keys() or any(cache["until"].get(s, 0) <= time.time() for s in scopes)
    if stale and cache["rows"] and all(s in cache["rows"] for s in scopes) and not _worker:
        _schedule_levels(path, agent_names)
    elif stale:
        with path.with_suffix(".lock").open("a") as lock:
            if not _worker:
                # Other cold starts wait for the first window, then reuse its reads.
                fcntl.flock(lock, fcntl.LOCK_EX)
                cache = read()
            cache["projects"] = {f: project_of(f) for f in folders}
            scopes = visible(cache)
            _refresh_levels(store, scopes, cache)
            for field in ("rows", "until"):
                cache[field] = {s: cache[field][s] for s in scopes}
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(cache, default=str))
            tmp.replace(path)
    order = {"Team": 0, "You": 2}
    out = [cache["rows"][s] for s in scopes if s in cache["rows"]]
    return sorted(out, key=lambda x: (order.get(x["label"], 1 if x["label"].startswith("Team") else 3), x["label"]))


def _folder(label: str) -> str:
    """The export folder for a level: org, team-<name>, project-<name>, you, claude-code, codex."""
    return {"Team": "org", "You": "you"}.get(label) or label.lower().replace(" ", "-").replace(":", "")


README = """# Gyoza export

Each folder is one level of knowledge: org/ (everyone on the team), team-<name>/ (one team), project-<name>/ (one project), you/ (every agent you use), claude-code/, codex/ and agent-<name>/ (one agent only).
Inside: goals.md, domain/*.md and skills/<name>/SKILL.md exactly as they are in the hub, memory.md to read, and memory.json with the exact memory data.
Keys and tokens are replaced with [removed]. Chats are not included: they are raw data and stay on the machine they came from.
Bring it back with `gyoza import <this folder>` (add --dry-run to see what would change first).
"""


def export(out: Path | None = None) -> Path:
    """A plain folder with every level the person reads."""
    from datetime import date

    from knowledge_factory.importer import SECRETS

    def clean(v):
        if isinstance(v, str):
            return SECRETS.sub("[removed]", v)
        return {k: clean(x) for k, x in v.items()} if isinstance(v, dict) else [clean(x) for x in v] if isinstance(v, list) else v

    out = (out or Path.home() / f"Gyoza-export-{date.today().isoformat()}").expanduser()
    for lv in levels(["claude-code", "codex"]):
        base = out / _folder(lv["label"])
        mem = clean(lv["memory"])
        files = {f["path"]: clean(f["content"]) for f in lv["files"]}
        files |= {"memory.md": memory_md(lv["label"], mem), "memory.json": json.dumps(mem, indent=1)}
        for path, text in files.items():
            (base / path).parent.mkdir(parents=True, exist_ok=True)
            (base / path).write_text(text)
    (out / "README.md").write_text(README)
    return out


def import_(folder: Path, dry: bool) -> list[str]:
    """Put an export back into the person's own levels (you and their agents) as new versions. Files
    land untested, memory lands as notes for the nightly run to fold in. Shared levels are skipped."""
    from datetime import date

    _, store, _, _ = _setup()
    scopes = {_folder(lv["label"]): lv["scope"] for lv in levels(["claude-code", "codex"])
              if lv["scope"].startswith(("person:", "agent:"))}
    report = []
    for sub in sorted(p for p in folder.expanduser().iterdir() if p.is_dir()):
        scope = scopes.get(sub.name)
        if not scope:
            report.append(f"{sub.name}/: skipped, a shared level changes only through its own nightly run")
            continue
        kb = store.kb(scope)
        latest = kb.pull()
        found = {p.relative_to(sub).as_posix(): p.read_text() for p in sub.rglob("*") if p.is_file()}
        changes = {p: c for p, c in found.items() if kb.allowed(p) and latest.files.get(p) != c}
        report += [f"{sub.name}/{p}: {'changed' if p in latest.files else 'new'}" for p in sorted(changes)]
        if changes and not dry:
            kb.push(changes, parent=latest.commit)
        if "memory.json" in found:
            mem = store.mem(scope)
            have = mem.load()
            known = {x.strip().lower() for x in memory_md("", have).splitlines()}
            new = [x[2:] for x in memory_md("", json.loads(found["memory.json"])).splitlines()
                   if x.startswith("- ") and x.strip().lower() not in known]
            report += [f"{sub.name}/memory: note: {t}" for t in new]
            if new and not dry:
                have["notes"] += [{"id": "n-" + hashlib.sha1(t.encode()).hexdigest()[:8], "text": t, "by": "import",
                                   "evidence": [], "at": date.today().isoformat()} for t in new]
                mem.save(have)
    return report or ["Nothing to import."]


def chats_by_day(days: int = 30) -> list[dict]:
    """Claude Code and Codex chats started each day on this machine, from their own files."""
    from . import local

    since = time.time() - days * 86400
    count: Counter = Counter()
    for c in local.chats(days):
        if c["time"] >= since:
            count[(datetime.fromtimestamp(c["time"]).strftime("%Y-%m-%d"), c["tool"])] += 1
    start = datetime.fromtimestamp(since)
    out = []
    for i in range(days + 1):
        d = datetime.fromtimestamp(start.timestamp() + i * 86400).strftime("%Y-%m-%d")
        out.append({"day": d, "claude": count[(d, "claude")], "codex": count[(d, "codex")]})
    return out


def weekly() -> dict:
    """The last saved weekly numbers, and a background refresh when they are old."""
    data = json.loads(CACHE.read_text()) if CACHE.exists() else {"weeks": [], "at": 0}
    if time.time() - data.get("at", 0) > STALE:
        subprocess.Popen([sys.executable, "-m", "gyoza.knowledge"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True, cwd=str(Path.home()))
    return data


def refresh() -> None:
    from knowledge_factory import metrics
    from knowledge_factory.config import apply_env, load_org, settings
    from knowledge_factory.hub import Store

    apply_env()
    rows = metrics.weekly(Store(load_org().hub_prefix).kb("org").client, settings().trace_projects, weeks=8)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CACHE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"weeks": rows, "at": time.time()}))
    tmp.replace(CACHE)


def activity() -> dict:
    return {"days": chats_by_day(), **weekly()}


if __name__ == "__main__":
    if sys.argv[1:2] == ["levels"]:
        levels(sys.argv[2:], _worker=True)
    else:
        refresh()


def waiting() -> list[dict]:
    """What waits for the person's OK: costly tests to run tonight, tested changes to make live.
    Each item also carries the live text and the waiting text of every changed file."""
    from knowledge_factory import people

    if not os.environ.get("KF_PERSON"):
        return []
    org, store, _, me = _setup()
    rows = people.waiting(org, store, me)

    def changes(w: dict) -> list[dict]:
        try:
            return file_changes(store, w["scope"], w.get("files") or [])
        except Exception:  # noqa: BLE001 - the list still shows if a file cannot be read
            return []
    with ThreadPoolExecutor(max_workers=8) as pool:
        return [{**w, "changes": c} for w, c in zip(rows, pool.map(changes, rows), strict=True)]


def approve(scope: str, test: bool) -> str:
    """Say yes to one scope's test, or make its tested changes live."""
    from knowledge_factory import people

    org, store, _, me = _setup()
    said = (people.approve_test if test else people.approve)(org, store, me, scope)
    if not test and said.startswith("Approved:"):
        mark_approved(scope)
    _changed(scope)
    return said


def mark_approved(scope: str) -> None:
    """Notes a shared level's live files after an approver's explicit yes; only these leave in the next sync."""
    if scope != "org" and not scope.startswith("team:"):
        return
    from . import space

    _org, store, _, _me = _setup()
    space.mark_approved(scope, _prod(store, scope).files)


def hold_shared_levels() -> None:
    """With KF_APPROVAL=auto the night run makes a change live itself only in the person's own levels. In the company
    or a team level a tested change waits at staging for an approver's yes, since that level can hold teammates'
    waiting changes and auto approval is one person's setting."""
    from knowledge_factory import hub

    if getattr(hub.Store.kb, "held", False):
        return
    opened = hub.Store.kb

    def kb(self, scope: str):
        found = opened(self, scope)
        if (scope == "org" or scope.startswith("team:")) and not getattr(found, "held", False):
            promote = found.promote
            found.promote = lambda commit, environment=hub.PRODUCTION: promote(
                commit, hub.STAGING if environment == hub.PRODUCTION else environment)
            found.held = True
        return found

    kb.held = True
    hub.Store.kb = kb


def _curator_texts(entries: list[dict]) -> dict[int, tuple[str, str]]:
    """The earlier and newer text of each learned change whose waiting version still differs from live."""
    out: dict[int, tuple[str, str]] = {}
    if not os.environ.get("KF_PERSON") or not entries:
        return out
    try:
        _org, store, _who, _me = _setup()
        from knowledge_factory.hub import PRODUCTION
    except Exception:  # noqa: BLE001 - the feed still shows without the hub
        return out
    snaps: dict[str, tuple] = {}

    def snap(scope: str):
        if scope not in snaps:
            kb = store.kb(scope)
            try:
                latest = kb.pull()
            except Exception:  # noqa: BLE001
                latest = None
            try:
                prod = kb.pull(PRODUCTION)
            except Exception:  # noqa: BLE001
                prod = None
            snaps[scope] = (latest, prod)
        return snaps[scope]

    for n, d in enumerate(entries):
        if d.get("before") is not None and d.get("after") is not None:
            out[n] = (d["before"], d["after"])
            continue
        kind, scope, item = d.get("kind"), d.get("scope"), d.get("item")
        if kind not in ("saved", "deleted") or not scope or not item:
            continue
        latest, prod = snap(scope)
        if latest is None:
            continue
        before = (prod.files.get(item) if prod else None) or ""
        if kind == "deleted":
            if item in latest.files:
                continue
            after = ""
        else:
            after = latest.files.get(item)
            if after is None:
                continue
        if before != after:
            out[n] = (before, after)
    return out


def curator(days: int = 14) -> dict:
    """The curator's work as a feed: each change it made with its reason and the chats behind it,
    the problems it noticed per chat, its recent runs, and what waits for the person."""
    import json
    import time
    from pathlib import Path

    from knowledge_factory.config import HOME

    since = time.time() - days * 86400
    entries = []
    log = HOME / "learned.jsonl"
    for line in (log.read_text().splitlines() if log.exists() else []):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        if d.get("at", 0) >= since:
            entries.append(d)
    # learned.jsonl keeps the change and its evidence, not the earlier text. The live and waiting
    # versions of the file hold both sides while the change is still waiting.
    texts = _curator_texts(entries)
    changes = [{**d, "before": texts.get(n, (None, None))[0], "after": texts.get(n, (None, None))[1],
                "kept": [k for k in ("at", "kind", "scope", "item", "reason", "evidence") if k in d]}
               for n, d in enumerate(entries)]
    noticed = []
    for p in (HOME / "moments").glob("*.json"):
        if p.stat().st_mtime < since:
            continue
        try:
            ms = json.loads(p.read_text()).get("moments", [])
        except (json.JSONDecodeError, OSError):
            continue
        if ms:
            kinds = {}
            for m in ms:
                kinds[m.get("kind", "other")] = kinds.get(m.get("kind", "other"), 0) + 1
            noticed.append({"chat": p.stem, "at": p.stat().st_mtime, "count": len(ms), "kinds": kinds,
                            "first": (ms[0].get("wanted") or "")[:200]})
    runs = []
    for name, kind in (("watch.log", "daytime"), ("nightly.log", "nightly")):
        f = HOME / name
        if not f.exists():
            continue
        text = f.read_text(errors="replace")[-200_000:]
        for block in text.split("=== ")[1:][-8:]:
            head, _, body = block.partition("\n")
            last = next((ln.strip() for ln in reversed(body.splitlines()) if ln.strip() and not ln.startswith("refreshed")), "")
            runs.append({"kind": kind, "when": head.strip(), "last": last[:240]})
    try:
        wait = waiting()
    except Exception:  # noqa: BLE001 - the feed still shows without the hub
        wait = []
    return {"changes": sorted(changes, key=lambda d: -d["at"]), "noticed": sorted(noticed, key=lambda d: -d["at"]),
            "runs": runs, "waiting": wait}


def people() -> list[dict]:
    """People in the company file and the teams each is in."""
    import tomllib

    from knowledge_factory.config import HOME

    f = HOME / "kf.toml"
    data = tomllib.loads(f.read_text()) if f.exists() else {}
    return [{"name": n, "teams": list(ts)} for n, ts in data.get("people", {}).items()]


def owners() -> dict[str, list[str]]:
    """Approvers listed per scope in the company file."""
    import tomllib

    from knowledge_factory.config import HOME

    f = HOME / "kf.toml"
    data = tomllib.loads(f.read_text()) if f.exists() else {}
    return {str(scope): [str(w) for w in (who if isinstance(who, list) else [who]) if w]
            for scope, who in data.get("owners", {}).items()}


def _set_row(table: str, key: str, values: list[str], *, drop: bool = False) -> None:
    """Sets one line of a table in the company file, keeping a copy and the rest of the file."""
    import re
    import time

    from knowledge_factory.config import HOME

    f = HOME / "kf.toml"
    text = f.read_text() if f.exists() else ""
    if f.exists():
        shutil.copy(f, HOME / f"kf.toml.bak-{time.strftime('%Y%m%d-%H%M%S')}")
    line, title = f"{json.dumps(key)} = {json.dumps(values)}", f"[{table}]"
    if title not in text:
        if not drop:
            text = text.rstrip() + f"\n\n{title}\n{line}\n"
    else:
        head, _, rest = text.partition(f"{title}\n")
        body, sep, tail = rest.partition("\n[")
        rows = [r for r in body.splitlines() if r.strip() and not re.match(rf'^\s*"?{re.escape(key)}"?\s*=', r)]
        lines = rows if drop else [*rows, line]
        text = head + (f"{title}\n" if lines else "") + ("\n".join(lines) + "\n" if lines else "") + (("\n[" + tail) if sep else "")
    f.write_text(text)


PERSON, TEAM = re.compile(r"[A-Za-z0-9@._+-]{1,80}"), re.compile(r"[a-z0-9][a-z0-9-]{0,40}")


def set_teams(name: str, teams: list[str]) -> str:
    """Put a person in these teams (an empty list leaves them in none)."""
    if not PERSON.fullmatch(name) or not all(TEAM.fullmatch(t) for t in teams):
        raise SystemExit("names: letters, digits and dashes; teams: lowercase letters, digits and dashes")
    _set_row("people", name, teams)
    return f"{name}: {', '.join(teams) or 'no team'}"


def places() -> dict:
    """Every level the person can share into, widest first, and whether their yes makes a change live there."""
    from knowledge_factory.config import load_org
    from knowledge_factory.traces import pseudonym

    who = os.environ.get("KF_PERSON", "")
    if not who:
        return {"person": "", "teams": [], "places": []}
    org, me = load_org(), pseudonym(who)
    scopes = ["org", *(f"team:{t}" for t in org.teams(me))]
    return {"person": who, "teams": list(org.teams(me)),
            "places": [{"scope": x, "yes": me in org.approvers(x), "nobody": not org.approvers(x),
                        "people": len(org.members(x[5:])) if x.startswith("team:") else len(org.teams_of)} for x in scopes]}


def share(path: str, to: str) -> str:
    """Copies one of the person's own skills or domains to a wider level. It goes live there once someone who
    approves for that level says yes. A level nobody approves for yet gets the person as its first approver."""
    from knowledge_factory import people as kf
    from knowledge_factory.config import load_org

    parts = Path(path).parts
    if len(parts) < 2 or parts[0] not in ("skills", "domain"):
        raise SystemExit("Only skills and domains can be shared.")
    if not os.environ.get("KF_PERSON"):
        raise SystemExit("Turn on learning first.")
    if to not in {x["scope"] for x in places()["places"]}:
        raise SystemExit(f"You are not in {to}. Join or create a team in Settings › Team and copies first.")
    org, store, who, me = _setup()
    if not org.approvers(to):
        from . import space

        _set_row("owners", to, space.shared_owners(to) or [who])
        org = load_org()
    kb = store.kb(to)
    drafts: dict[str, str] = {}
    prod: dict[str, str] = {}
    if me in org.approvers(to):
        # Making one shared file live promotes the scope's latest commit, so keep waiting changes out of it.
        prod = _prod(store, to).files
        latest = kb.pull().files
        drafts = {p: t for p, t in latest.items() if not p.startswith("proposals/") and prod.get(p) != t}
        if drafts:
            kb.push({p: prod.get(p) for p in drafts}, parent=kb.pull().commit)
    before = kb.pull().files
    try:
        said = kf.share(org, store, me, parts[1].removesuffix(".md"), to)
        if me in org.approvers(to):
            mark_approved(to)
        else:
            from . import space

            after = kb.pull().files
            space.mark_shared(to, {p: t for p, t in after.items() if before.get(p) != t and not p.startswith("proposals/")})
    finally:
        if drafts:
            live = _prod(store, to).files
            shared = {p for p in set(live) | set(prod) if live.get(p) != prod.get(p)}
            keep = {p: t for p, t in drafts.items() if p not in shared}
            if keep:
                kb.push(keep, parent=kb.pull().commit)
    _changed(to)
    return said


def remember(text: str) -> str:
    """A fact or preference the person states, saved to their memory (it joins memory tonight)."""
    from . import vault

    _org, store, _who, me = _setup()
    nid = store.mem(f"person:{me}").note(vault.redact(text.strip()), by="gyoza-app")
    _changed(f"person:{me}")
    return "Noted. It joins your memory tonight." if nid.startswith("n-") else "Already noted."


def wrong(problem: str, where: str = "") -> str:
    """The person says an answer was wrong: recorded for the curator, which turns it into a lesson."""
    from knowledge_factory.config import settings
    from knowledge_factory.flags import record_flag
    from knowledge_factory.hub import make_client

    who = os.environ.get("KF_PERSON", "")
    try:
        record_flag(make_client(), settings().flags_project, where or "chat", problem.strip(), "", agent="gyoza-app", person=who)
    except Exception:  # noqa: BLE001 - if tracing is unavailable the correction is kept in memory instead
        return remember(f"Correction ({where or 'chat'}): {problem}")
    return "Thanks. The curator turns this into a lesson on its next run."
