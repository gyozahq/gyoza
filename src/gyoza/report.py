"""What an unattended run did: commands run, files changed, network and tools used, cost, and what it was refused.
Built from the run's events after it ends, kept on its ticket or agent log, and shown in its push notice."""

from __future__ import annotations

import re
import subprocess
import urllib.parse
from pathlib import Path

from . import vault

KEEP = 20
# Commands that reach the network, by their first words.
NETWORK = re.compile(r"(?:^|[\s;&|(])(curl|wget|ssh|scp|rsync|gh|brew|pnpm|yarn|npx|git (?:push|pull|fetch|clone)"
                     r"|npm (?:i|install|ci|publish)|pip3? install|uv (?:add|sync|pip)|cargo (?:add|install|fetch))\b")
REFUSED = re.compile(r"(?i)permission|not permitted|denied|not allowed|blocked|sandbox")
EDITS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
SHELLS = ("Bash", "shell")


def _host(url: str) -> str:
    return urllib.parse.urlsplit(url).hostname or url[:80]


def _add(into: list, item: str) -> None:
    item = " ".join(str(item).split())[:200]
    if item and item not in into:
        into.append(item)


def build(events: list[dict], files: list[str] = (), refused: list[str] = (), cost: float | None = None) -> dict:
    """The report for one run from its tool, output and done events. `files` and `refused` add what was seen elsewhere."""
    out = {"commands": [], "files": [], "network": [], "tools": {}, "refused": [], "cost": cost}
    names = {}
    for e in events:
        kind = e.get("t")
        if kind == "tool":
            name, given = str(e.get("name") or "tool"), e.get("input") if isinstance(e.get("input"), dict) else {}
            names[e.get("id")] = name
            out["tools"][name] = out["tools"].get(name, 0) + 1
            if name in SHELLS and (cmd := str(given.get("command") or "")):
                _add(out["commands"], cmd)
                if found := NETWORK.search(cmd):
                    _add(out["network"], found.group(1))
            elif name in EDITS:
                _add(out["files"], given.get("file_path") or given.get("notebook_path") or "")
            elif name == "file change":
                for c in given.get("changes") or []:
                    _add(out["files"], c.get("path", "") if isinstance(c, dict) else c)
            elif name == "WebFetch":
                _add(out["network"], _host(str(given.get("url") or "")))
            elif name in ("WebSearch", "web search"):
                _add(out["network"], "web search")
            if e.get("connector"):
                _add(out["network"], f"{e['connector']} connector")
        elif kind == "output" and e.get("error") and REFUSED.search(str(e.get("text") or "")):
            _add(out["refused"], f"{names.get(e.get('id'), 'tool')}: {e.get('text')}")
        elif kind == "done" and isinstance(e.get("value_usd"), (int, float)):
            out["cost"] = round((out["cost"] or 0) + e["value_usd"], 4)
    for f in files:
        _add(out["files"], f)
    for r in refused:
        _add(out["refused"], r)
    out["counts"] = {k: len(out[k]) for k in ("commands", "files", "network", "refused")}
    for k in ("commands", "files", "network", "refused"):
        out[k] = out[k][:KEEP]
    return vault.redact(out)


def changed(copy: str, since: str) -> list[str]:
    """Files a copy changed after commit `since`, committed or not."""
    def git(*args: str) -> str:
        try:
            return subprocess.run(["git", *args], cwd=copy, capture_output=True, text=True, timeout=30).stdout
        except (OSError, subprocess.SubprocessError):
            return ""
    if not since or not Path(copy).is_dir():
        return []
    names = git("diff", "--name-only", since).splitlines() + git("ls-files", "--others", "--exclude-standard").splitlines()
    return list(dict.fromkeys(n for n in names if n))


def head(copy: str) -> str:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=copy, capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def snapshot(folder: Path) -> dict[str, tuple[float, int]]:
    """Each file under `folder` with its time and size, to tell later what a run changed."""
    if not folder.is_dir():
        return {}
    return {str(p.relative_to(folder)): (p.stat().st_mtime, p.stat().st_size)
            for p in folder.rglob("*") if p.is_file() and ".git" not in p.parts}


def since(before: dict, folder: Path) -> list[str]:
    now = snapshot(folder)
    return sorted([p for p, v in now.items() if before.get(p) != v] + [f"{p} (deleted)" for p in before if p not in now])


def _many(n: int, one: str, more: str = "") -> str:
    return f"{n} {one}" if n == 1 else f"{n} {more or one + 's'}"


def line(r: dict) -> str:
    """The report as one short sentence, for a push notice or a list row."""
    if not r:
        return ""
    n = r.get("counts") or {k: len(r.get(k) or []) for k in ("commands", "files", "network", "refused")}
    bits = [f"ran {_many(n['commands'], 'command')}" if n["commands"] else "ran no commands",
            f"changed {_many(n['files'], 'file')}" if n["files"] else "changed no files"]
    if n["network"]:
        bits.append("used " + ", ".join((r.get("network") or [])[:3]))
    if isinstance(r.get("cost"), (int, float)):
        bits.append(f"cost ${r['cost']:.2f}")
    text = ", ".join(bits)
    text = text[0].upper() + text[1:] + "."
    if n["refused"]:
        text += f" Refused {_many(n['refused'], 'time')}: {(r.get('refused') or [''])[0][:80]}"
    return text


def notable(r: dict) -> bool:
    """Whether a run's report is worth a push notice on its own: it changed files or was refused something."""
    n = (r or {}).get("counts") or {}
    return bool(n.get("files") or n.get("refused"))
