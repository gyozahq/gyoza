"""Phones and other computers that use this Gyoza over the same network. Off until the person turns it on.
Each device pairs once with a short-lived code and gets its own key, which can be removed at any time."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

FILE = Path.home() / ".gyoza" / "devices.json"
PORT = int(os.environ.get("GYOZA_DEVICES_PORT") or 8791)
CODE_LASTS = 300
# What only the Mac itself may do: accounts, connectors, providers, and other devices.
MAC_ONLY = {"accounts", "connectors", "devices", "import", "learning", "open", "open-url", "provider", "workspace"}


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _read() -> dict:
    try:
        return json.loads(FILE.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def _change(fn):
    """Applies `fn` to the saved state while no other process can, and returns what it returns."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = _read()
        out = fn(state)
        new = FILE.with_suffix(".new")
        new.touch(mode=0o600)
        new.write_text(json.dumps(state, indent=1))
        os.replace(new, FILE)
    return out


def address() -> str:
    """This Mac's address on the local network. Nothing is sent to find it."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return ""


def _up() -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", PORT)) == 0


def view() -> dict:
    state = _read()
    return {"on": bool(state.get("on")), "address": address(),
            "devices": [{"id": d["id"], "name": d["name"], "added": d["added"], "seen": d.get("seen", 0)}
                        for d in state.get("devices", [])]}


def turn(on: bool) -> dict:
    """Starts or stops listening. The running server sees the change itself."""
    _change(lambda s: s.update(on=on, code=None))
    if on:
        keep()
    return view()


def keep() -> None:
    """Starts the server if it should be running and is not."""
    if not _read().get("on") or _up():
        return
    logs = Path.home() / ".gyoza" / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    with (logs / "devices.log").open("a") as out:
        subprocess.Popen([sys.executable, "-m", "gyoza.cli", "devices", "serve"], stdin=subprocess.DEVNULL, stdout=out,
                         stderr=out, start_new_session=True)


def code() -> dict:
    """A link that pairs one device, once, within a few minutes."""
    from . import web

    if not web.screens():
        raise SystemExit("Other devices have no screens to open yet. Quit the installed Gyoza app, open it again, then try again.")
    if not (at := address()):
        raise SystemExit("This Mac is not on a network.")
    made = secrets.token_urlsafe(16)
    _change(lambda s: s.update(code={"hash": _hash(made), "until": time.time() + CODE_LASTS}))
    return {"url": f"http://{at}:{PORT}/pair#{made}", "lasts": CODE_LASTS}


def pair(made: str, name: str) -> str:
    """Trades a code for a key. Returns nothing for a wrong, used or old code."""
    key = secrets.token_urlsafe(32)

    def use(s: dict) -> str:
        want = s.get("code") or {}
        if not s.get("on") or want.get("until", 0) < time.time() or not secrets.compare_digest(want.get("hash", ""), _hash(made)):
            return ""
        s["code"] = None
        s.setdefault("devices", []).append({"id": secrets.token_hex(4), "name": " ".join(name.split())[:40] or "Device",
                                            "hash": _hash(key), "added": time.time(), "seen": time.time()})
        return key
    return _change(use)


def known(key: str) -> bool:
    """Whether a key belongs to a paired device. Notes when it was last used, at most once a minute."""
    state = _read()
    want = _hash(key)
    d = next((d for d in state.get("devices", []) if secrets.compare_digest(d["hash"], want)), None) if key and state.get("on") else None
    if d and time.time() - d.get("seen", 0) > 60:
        _change(lambda s: [x.update(seen=time.time()) for x in s.get("devices", []) if x["id"] == d["id"]])
    return bool(d)


def remove(device: str) -> dict:
    _change(lambda s: s.update(devices=[d for d in s.get("devices", []) if d["id"] != device]))
    return view()


def serve() -> None:
    from http.server import ThreadingHTTPServer

    from . import web

    server = ThreadingHTTPServer(("0.0.0.0", PORT), web.handler(known, web.local_network(PORT), device=True))

    def watch() -> None:
        while _read().get("on"):
            time.sleep(2)
        server.shutdown()
    threading.Thread(target=watch, daemon=True).start()
    server.serve_forever()
