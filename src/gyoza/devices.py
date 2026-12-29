"""Phones and other computers that use this Gyoza over the same network or Tailscale. Off until the person turns it on.
Each device pairs once with a short-lived code and gets its own key, which can be removed at any time.
`gyoza host` runs the same server in the foreground, with the minute loop, on an always-on computer."""

from __future__ import annotations

import fcntl
import hashlib
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from functools import lru_cache
from http.server import ThreadingHTTPServer
from pathlib import Path

FILE = Path.home() / ".gyoza" / "devices.json"
PORT = int(os.environ.get("GYOZA_DEVICES_PORT") or 8791)
TLS_PORT = int(os.environ.get("GYOZA_DEVICES_TLS_PORT") or PORT + 1)
TLS_ON = False
CODE_LASTS = 300
# The command line tool inside the Tailscale app, for when none is on PATH.
TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
LINUX_TAILSCALE = ("/usr/bin/tailscale", "/usr/local/bin/tailscale")
# What only the Mac itself may do: accounts, connectors, providers, agent settings, and other devices.
MAC_ONLY = {"account", "accounts", "connectors", "devices", "editor", "import", "learning", "open", "open-url", "provider", "templates", "workspace"}
AGENT_RIGHTS = ("--connectors", "--model", "--push", "--runs", "--on", "--off", "--at", "--action")


def mac_only(args: list[str]) -> bool:
    """Whether a command is kept for the Mac. An agent's model and rights are, also when set as it is made."""
    if args[0] in MAC_ONLY or args[:2] in (["agent", "set"], ["agent", "model"], ["team", "wake"], ["team", "history"], ["team", "remove"], ["prs", "merge"],
                                           ["vault", "set"], ["vault", "remove"], ["budget", "agent"]):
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
    """Whether Gyoza's device server answers on its port. Another program on that port does not count."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/pair", timeout=1) as r:
            return b"Connect this device" in r.read()
    except (OSError, ValueError):
        return False


def _tls_up(at: str) -> bool:
    with socket.socket() as s:
        s.settimeout(0.2)
        return s.connect_ex((at, TLS_PORT)) == 0


def _tailscale_tool() -> str:
    return tailscale_tool()


def certificate() -> tuple[Path, Path] | None:
    """This Mac's own Tailscale certificate, asked from Tailscale when missing or old. None without Tailscale."""
    away = tailnet()
    if len(away) < 2 or not away[1] or not (tool := _tailscale_tool()):
        return None
    base = Path.home() / ".gyoza"
    cert, key = base / "tailscale.crt", base / "tailscale.key"
    if cert.is_file() and key.is_file() and time.time() - cert.stat().st_mtime < 7 * 86400:
        return cert, key
    base.mkdir(parents=True, exist_ok=True)
    try:
        done = subprocess.run([tool, "cert", "--cert-file", str(cert), "--key-file", str(key), away[1]],
                              capture_output=True, timeout=30, env={**os.environ, "TAILSCALE_BE_CLI": "1"})
    except (OSError, subprocess.SubprocessError):
        done = None
    if done and done.returncode == 0 and cert.is_file() and key.is_file() and cert.stat().st_size and key.stat().st_size:
        os.chmod(key, 0o600)
        os.chmod(cert, 0o600)
        return cert, key
    if cert.is_file() and key.is_file() and cert.stat().st_size and key.stat().st_size:
        return cert, key
    return None


def tls_server(check):
    """HTTPS server on the Tailscale address only, or None when Tailscale or its certificate is missing."""
    from . import web

    pair, away = certificate(), tailnet()
    if not pair or len(away) < 2 or not away[1]:
        return None
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    try:
        ctx.load_cert_chain(str(pair[0]), str(pair[1]))
        server = Server((away[0], TLS_PORT), web.handler(check, web.local_network(TLS_PORT), device=True))
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
    except (OSError, ssl.SSLError, ValueError):
        return None
    return server


def _link_local(at: str) -> bool:
    """A self-assigned address (169.254.x.x), which a phone cannot open."""
    try:
        return ipaddress.ip_address(at).is_link_local
    except ValueError:
        return False


def _plain(away: tuple) -> str:
    """Why a pairing link is plain HTTP, and how to get HTTPS."""
    if len(away) > 1 and away[1]:
        return ("Plain HTTP. Tailscale encrypts the connection, but notifications need HTTPS. Turn on HTTPS certificates "
                "in the Tailscale admin console (DNS, HTTPS Certificates), then make a new code.")
    return ("Plain HTTP over your network: anyone on it can read what is sent. Use it only on a network you trust, "
            "or install Tailscale on both devices for HTTPS.")


def view() -> dict:
    state, away = _read(), tailnet()
    near = "" if away else address()
    secure = len(away) > 1 and bool(away[1]) and bool(state.get("on")) and _tls_up(away[0])
    return {"on": bool(state.get("on")), "address": away[0] if away else "" if _link_local(near) else near, "away": bool(away),
            "https": secure, "warning": "" if secure else _plain(away),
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
    from . import account

    if not (_read().get("on") or account.active()) or _up():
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
        raise SystemExit("Other devices have no screens to open yet. Open the installed Gyoza app once, or in the gyoza repo run: "
                         + web.BUILD)
    away = tailnet()
    at = (away[0] if away else "") or address()
    try:
        local = ipaddress.ip_address(at).is_private
    except ValueError:
        local = at.lower().endswith(".local")
    if not at or _link_local(at) or not (local or at in away):
        raise SystemExit("This computer has no private or Tailscale address. Run `tailscale up` first.")
    if not _read().get("on"):
        turn(True, start=False)
    keep()
    # A server that was just started takes a moment to listen.
    for _ in range(10):
        if _up():
            break
        time.sleep(0.3)
    else:
        raise SystemExit(f"Another program uses port {PORT}, so other devices cannot reach Gyoza. "
                         "Close it, or set GYOZA_DEVICES_PORT to a free port.")
    # With a Tailscale name the link is HTTPS once the server has its certificate, which can take a few seconds.
    secure = len(away) > 1 and bool(away[1]) and TLS_PORT != PORT
    for _ in range(20 if secure else 0):
        if _tls_up(away[0]):
            break
        time.sleep(0.3)
    else:
        secure = False
    base = f"https://{away[1]}:{TLS_PORT}" if secure else f"http://{at}:{PORT}"
    made = secrets.token_urlsafe(16)
    _change(lambda s: s.update(code={"hash": _hash(made), "until": time.time() + CODE_LASTS}))
    return {"url": f"{base}/pair#{made}", "lasts": CODE_LASTS, "https": secure, "warning": "" if secure else _plain(away)}


def device_name(user_agent: str) -> str:
    """A short name from a browser's user agent: the device and the browser."""
    ua = user_agent or ""
    touch = re.search(r"maxTouchPoints=(\d+)", ua)
    if "iPhone" in ua:
        device = "iPhone"
    elif "iPad" in ua or ("Macintosh" in ua and touch and int(touch.group(1)) > 1):
        device = "iPad"
    elif "Android" in ua:
        device = "Android"
    elif "Windows" in ua:
        device = "Windows"
    elif "Linux" in ua:
        device = "Linux"
    elif re.search(r"Macintosh|Mac OS X|Mac", ua):
        device = "Mac"
    else:
        device = "Device"
    if re.search(r"Edg/|EdgA/|EdgiOS/", ua):
        browser = "Edge"
    elif "OPR/" in ua:
        browser = "Opera"
    elif re.search(r"CriOS|Chrome/|Chromium", ua):
        browser = "Chrome"
    elif re.search(r"FxiOS|Firefox/", ua):
        browser = "Firefox"
    elif "Safari/" in ua and "Version/" in ua:
        browser = "Safari"
    else:
        browser = ""
    return f"{device} · {browser}" if browser else device


def pair(made: str, user_agent: str) -> str:
    """Trades a code for a key. Returns nothing for a wrong, used or old code."""
    key = secrets.token_urlsafe(32)

    def use(s: dict) -> str:
        want = s.get("code") or {}
        if not s.get("on") or want.get("until", 0) < time.time() or not secrets.compare_digest(want.get("hash", ""), _hash(made)):
            return ""
        s["code"] = None
        s.setdefault("devices", []).append({"id": secrets.token_hex(4), "name": device_name(user_agent)[:40],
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


def rename(device: str, name: str) -> dict:
    """Gives one paired device another name."""
    clean = " ".join(name.split())[:40]
    if not clean:
        raise SystemExit("A device needs a name.")

    def use(s: dict) -> None:
        hit = next((d for d in s.get("devices", []) if d["id"] == device), None)
        if not hit:
            raise SystemExit("No such device.")
        hit["name"] = clean

    _change(use)
    return view()


def _device(s: dict, key: str) -> dict | None:
    want = _hash(key)
    return next((d for d in s.get("devices", []) if secrets.compare_digest(d["hash"], want)), None)


def push_info(key: str) -> dict:
    """What a paired device needs to subscribe: the public key, the https state and whether it is subscribed."""
    from . import push

    d = _device(_read(), key)
    return {"key": push.public_key(), "subscribed": bool(d and d.get("push")), "https": TLS_ON}


def _push_endpoint(endpoint: str) -> bool:
    """Push services use public HTTPS addresses. Local HTTP stays only for tests on this Mac."""
    parts = urllib.parse.urlsplit(endpoint)
    host = (parts.hostname or "").lower()
    if not host:
        return False
    if parts.scheme == "http":
        return host in ("127.0.0.1", "localhost")
    if parts.scheme != "https" or host == "localhost" or host.endswith(".local"):
        return False
    try:
        return ipaddress.ip_address(host).is_global
    except ValueError:
        return True


def push_save(key: str, subscription: dict | None) -> bool:
    """Stores or removes one device's push subscription next to its pairing."""
    def save(s: dict) -> bool:
        d = _device(s, key)
        if not d or not s.get("on"):
            return False
        if subscription is None:
            d.pop("push", None)
            return True
        endpoint = subscription.get("endpoint") if isinstance(subscription, dict) else None
        keys = subscription.get("keys") if isinstance(subscription, dict) else None
        if not isinstance(endpoint, str) or not _push_endpoint(endpoint) or not isinstance(keys, dict):
            raise ValueError("bad subscription")
        if not all(isinstance(keys.get(k), str) and keys.get(k) for k in ("p256dh", "auth")):
            raise ValueError("bad subscription")
        d["push"] = {"endpoint": endpoint, "keys": {"p256dh": keys["p256dh"], "auth": keys["auth"]}}
        return True
    return _change(save)


def push_targets() -> list[tuple[str, dict]]:
    """The device id and push subscription of every paired device that allowed notifications."""
    state = _read()
    if not state.get("on"):
        return []
    return [(d["id"], d["push"]) for d in state.get("devices", []) if isinstance(d.get("push"), dict)]


def drop_push(device: str, endpoint: str) -> None:
    """Forgets a subscription the push service no longer knows."""
    def drop(s: dict) -> None:
        for d in s.get("devices", []):
            if d["id"] == device and (d.get("push") or {}).get("endpoint") == endpoint:
                d.pop("push", None)
    _change(drop)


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
    from . import account

    global TLS_ON
    server = make_server()
    extra: list[Server] = []

    def tls() -> None:
        global TLS_ON
        while _read().get("on") or account.active():
            if TLS_ON or TLS_PORT == PORT:
                time.sleep(10)
                continue
            if (made := tls_server(known)) is not None:
                TLS_ON = True
                extra.append(made)
                threading.Thread(target=made.serve_forever, daemon=True).start()
                return
            time.sleep(10)

    def watch() -> None:
        while _read().get("on") or account.active():
            time.sleep(2)
        for one in [server, *extra]:
            one.shutdown()
    threading.Thread(target=tls, daemon=True).start()
    threading.Thread(target=watch, daemon=True).start()
    linked = threading.Event()
    threading.Thread(target=account.loop, args=(linked,), daemon=True).start()
    threading.Thread(target=account.serve_relay, args=(known, linked), daemon=True).start()
    try:
        server.serve_forever()
    finally:
        linked.set()
