"""Phones and other computers that use this Gyoza over the same network or Tailscale. Off until the person turns it on.
Each device pairs once with a short-lived code and gets its own key, which can be removed at any time.
`gyoza host` runs the same server in the foreground, with the minute loop, on an always-on computer."""

from __future__ import annotations

import fcntl
import hashlib
import ipaddress
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from functools import lru_cache
from http.server import ThreadingHTTPServer
from pathlib import Path

FILE = Path.home() / ".gyoza" / "devices.json"
PORT = int(os.environ.get("GYOZA_DEVICES_PORT") or 8791)
CODE_LASTS = 300
# The command line tool inside the Tailscale app, for when none is on PATH.
TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
LINUX_TAILSCALE = ("/usr/bin/tailscale", "/usr/local/bin/tailscale")
# What only the Mac itself may do: accounts, connectors, providers, and other devices.
MAC_ONLY = {"accounts", "connectors", "devices", "import", "learning", "open", "open-url", "provider", "workspace"}
AGENT_RIGHTS = ("--connectors", "--push", "--runs")


def mac_only(args: list[str]) -> bool:
    """Whether a command is kept for the Mac. An agent's rights are, also when shortened or set as it is made."""
    if args[0] in MAC_ONLY or args[:2] in (["agent", "set"], ["team", "wake"], ["team", "history"]):
        return True
    options = [a.split("=")[0] for a in args if a.startswith("--") and a != "--"]
    return args[:2] == ["agent", "new"] and any(right.startswith(o) for o in options for right in AGENT_RIGHTS)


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


@lru_cache(maxsize=1)
def _tailscale(tool: str, tick: int) -> tuple:
    try:
        out = subprocess.run([tool, "status", "--json"], capture_output=True, timeout=3, check=True,
                             env={**os.environ, "TAILSCALE_BE_CLI": "1"}).stdout
        state = json.loads(out)
        me = state["Self"]
        ip = next(a for a in me["TailscaleIPs"] if ipaddress.ip_address(a) in ipaddress.ip_network("100.64.0.0/10"))
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, StopIteration):
        return ()
    if state.get("BackendState") != "Running":
        return ()
    return tuple(a for a in (ip, str(me.get("DNSName") or "").rstrip(".").lower()) if a)


def tailscale_tool() -> str:
    """The tailscale tool on PATH, else the Mac app or the usual Linux places."""
    if found := shutil.which("tailscale"):
        return found
    places = ((TAILSCALE,) if sys.platform == "darwin" else ()) + LINUX_TAILSCALE
    return next((path for path in places if os.path.exists(path)), "")


def tailnet() -> tuple:
    """This computer's Tailscale address, then its Tailscale name. Empty unless Tailscale is running."""
    tool = tailscale_tool()
    return _tailscale(tool, int(time.monotonic() // 10)) if tool else ()


def _up() -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", PORT)) == 0


def view() -> dict:
    state, away = _read(), tailnet()
    return {"on": bool(state.get("on")), "address": away[0] if away else address(), "away": bool(away),
            "devices": [{"id": d["id"], "name": d["name"], "added": d["added"], "seen": d.get("seen", 0)}
                        for d in state.get("devices", [])]}


def turn(on: bool, start: bool = True) -> dict:
    """Starts or stops listening. The running server sees the change itself."""
    _change(lambda s: s.update(on=on, code=None))
    if on and start:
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
        raise SystemExit("Other devices have no screens to open yet. In the gyoza repo run: "
                         "npm --prefix app/web ci && npm --prefix app/web run build")
    away = tailnet()
    at = (away[0] if away else "") or address()
    try:
        local = ipaddress.ip_address(at).is_private
    except ValueError:
        local = at.lower().endswith(".local")
    if not at or not (local or at in away):
        raise SystemExit("This computer has no private or Tailscale address. Run `tailscale up` first.")
    if not _read().get("on"):
        turn(True, start=False)
    keep()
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


class Server(ThreadingHTTPServer):
    """Drops a connection that arrives on any address but this computer's private ones and its Tailscale one."""

    def verify_request(self, request, client_address) -> bool:
        at = request.getsockname()[0]
        return ipaddress.ip_address(at).is_private or at in tailnet()


def make_server(port: int = PORT) -> Server:
    """The device server. The host check uses the port it really bound, so port 0 works too."""
    from . import web

    server = Server(("0.0.0.0", port), None)
    server.RequestHandlerClass = web.handler(known, web.local_network(server.server_port), device=True)
    return server


def serve() -> None:
    server = make_server()

    def watch() -> None:
        while _read().get("on"):
            time.sleep(2)
        server.shutdown()
    threading.Thread(target=watch, daemon=True).start()
    server.serve_forever()
