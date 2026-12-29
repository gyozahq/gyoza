"""The vault: secrets a project's agents get as environment variables, such as a test database URL.
On a Mac each value lives in the Keychain and the file keeps only names and scopes. Without the Keychain,
on a Linux host, the values sit in that file, readable only by the person."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

FILE = Path.home() / ".gyoza" / "vault.json"
SERVICE = "gyoza-vault"
NAME = re.compile(r"^[A-Z_][A-Z0-9_]*$")
SHORTEST = 8  # shorter values would hide ordinary words in the text they are taken out of
_cache: tuple = ((), {})


def keychain() -> bool:
    return bool(shutil.which("security"))


def scope(folder: str = "") -> str:
    """`all`, or the project folder; a Gyoza copy counts as the repo it was made from."""
    if not folder or folder == "all":
        return "all"
    from . import git

    path = Path(folder).expanduser().resolve()
    return str((git.main_repo(path) or path) if git.is_copy(path) else path)


def _read() -> dict:
    try:
        data = json.loads(FILE.read_text())
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as e:
        raise SystemExit(f"Could not read the vault file: {e}") from e
    return data if isinstance(data, dict) else {}


def _save(data: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write(json.dumps(data, indent=1))
    os.replace(tmp, FILE)


def _security(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["security", *args], capture_output=True, text=True, timeout=20, check=False)


def names(folder: str = "") -> list[dict]:
    """Each name and its scope, never a value. A folder lists its own names and the ones for all projects."""
    want = {"all", scope(folder)} if folder else None
    rows = [dict(zip(("scope", "name"), key.rsplit(":", 1))) for key in _read()]
    rows.sort(key=lambda r: (r["scope"] != "all", r["scope"], r["name"]))
    return [{"name": r["name"], "scope": r["scope"]} for r in rows if want is None or r["scope"] in want]


def set_(name: str, value: str, folder: str = "") -> dict:
    if not NAME.match(name):
        raise SystemExit("A name is capital letters, digits and _, like TEST_DATABASE_URL.")
    if name in ("PATH", "HOME") or name.startswith("GYOZA_"):
        raise SystemExit("Names starting with GYOZA_, and PATH and HOME, are reserved by Gyoza. Pick another name.")
    value = value.strip("\r\n")
    if len(value) < SHORTEST:
        raise SystemExit(f"A value needs at least {SHORTEST} characters.")
    key, data = f"{scope(folder)}:{name}", _read()
    if keychain():
        done = _security("add-generic-password", "-U", "-s", SERVICE, "-a", key, "-w", value)
        if done.returncode:
            raise SystemExit(f"The Keychain refused it: {done.stderr.strip()}")
        data[key] = None
    else:
        data[key] = value
    _save(data)
    return {"name": name, "scope": scope(folder), "kept": "keychain" if keychain() else str(FILE)}


def remove(name: str, folder: str = "") -> list[dict]:
    key, data = f"{scope(folder)}:{name}", _read()
    if key not in data:
        raise SystemExit(f"No {name} in the vault for {scope(folder)}.")
    if keychain():
        _security("delete-generic-password", "-s", SERVICE, "-a", key)
    del data[key]
    _save(data)
    return names()


def values() -> dict:
    """Every value by its `scope:NAME`, read again only when the vault file changes."""
    global _cache
    try:
        st = FILE.stat()
    except FileNotFoundError:
        return {}
    stamp = (st.st_mtime_ns, st.st_size)
    if _cache[0] != stamp:
        found = {}
        for key, value in _read().items():
            if value is None and keychain():
                done = _security("find-generic-password", "-s", SERVICE, "-a", key, "-w")
                value = done.stdout.rstrip("\n") if done.returncode == 0 else ""
            if value:
                found[key] = value
        _cache = (stamp, found)
    return _cache[1]


def env(folder: str = "") -> dict:
    """The variables an agent run in this folder gets: the ones for all projects, then the project's own."""
    found = values()
    if not found:
        return {}
    here = scope(folder)
    pick = lambda s: {k.rsplit(":", 1)[1]: v for k, v in found.items() if k.rsplit(":", 1)[0] == s}
    return {**pick("all"), **(pick(here) if here != "all" else {})}


def get(name: str, folder: str = "") -> str:
    return env(folder).get(name, "")


def redact(v):
    """Text, or JSON-like data, with every vault value replaced by [NAME]."""
    found = [(value, f"[{key.rsplit(':', 1)[1]}]") for key, value in sorted(values().items(), key=lambda kv: -len(kv[1]))]

    def walk(x):
        if isinstance(x, str):
            for value, name in found:
                x = x.replace(value, name)
            return x
        if isinstance(x, dict):
            return {k: walk(y) for k, y in x.items()}
        return [walk(y) for y in x] if isinstance(x, list) else x

    return walk(v) if found else v


def redact_file(path: str | Path) -> None:
    """Takes the vault's values out of a chat file the agent saved, also where JSON escaped them."""
    path, found = Path(path), values()
    try:
        text = path.read_text()
    except (OSError, UnicodeDecodeError):
        return
    new = text
    for key, value in sorted(found.items(), key=lambda kv: -len(kv[1])):
        for form in {value, json.dumps(value)[1:-1]}:
            new = new.replace(form, f"[{key.rsplit(':', 1)[1]}]")
    if new != text:
        tmp = path.with_suffix(".vault-tmp")
        tmp.write_text(new)
        os.replace(tmp, path)
