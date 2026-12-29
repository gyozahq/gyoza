"""Your Gyoza account: this computer joins it when you choose, and browsers signed in to it can find this computer.
The account service only says who is signed in and which computers are theirs. It never sees chats or files, and it
grants nothing here: a signed-in browser gets nothing until you approve it on this computer, to view or to control."""

from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import os
import re
import secrets
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

FILE = Path.home() / ".gyoza" / "account.json"
BEAT = 15  # seconds between heartbeats
CACHE = 15  # longest a session check is trusted for reading
GRACE = 300  # how long already-approved browsers may keep reading while the account service cannot be reached
SIG = "gyoza-sig-v0"
COOKIE = "__Host-gyoza_session"
CREDENTIALS = {"key", "token", "access_token", "api_key", "code", "session", "t"}  # never accepted in a device link
GRANTS = ("view", "control")
# What a browser allowed only to view may run: reading, never changing.
READ_COMMANDS = {"activity", "agents", "changes", "chat", "checkpoint", "commands", "connectors", "file", "files",
                 "image", "knowledge", "learning", "limits", "live", "loads", "markdown", "models", "places", "projects",
                 "prompts", "shared", "start", "usage", "waiting", "workspace"}


class Unreachable(ConnectionError):
    """The account service did not answer."""


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _read() -> dict:
    try:
        return json.loads(FILE.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def _change(fn):
    """Applies `fn` to the saved state while no other process can, and returns what it returns. The file is private to you."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = _read()
        out = fn(state)
        new = FILE.with_suffix(".new")
        new.touch(mode=0o600)
        os.chmod(new, 0o600)
        new.write_text(json.dumps(state, indent=1))
        os.replace(new, FILE)
    return out


def _key(state: dict) -> Ed25519PrivateKey:
    return Ed25519PrivateKey.from_private_bytes(_unb64(state["key"]))


def _public(state: dict) -> str:
    raw = _key(state).public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return _b64(raw)


def canonical(method: str, path: str, host: str, at: str, nonce: str, body: bytes) -> bytes:
    """The exact bytes this computer signs for one request to the account service."""
    return "\n".join((SIG, method, path, host, at, nonce, hashlib.sha256(body).hexdigest())).encode()


def _check_url(url: str) -> str:
    """The account service's address: HTTPS, or plain HTTP only on this computer for testing."""
    url = (url or "").strip().rstrip("/")
    parts = urllib.parse.urlsplit(url)
    local = (parts.hostname or "") in ("127.0.0.1", "localhost", "::1") or (parts.hostname or "").endswith(".localhost")
    if not parts.hostname or parts.username or parts.password or parts.query or parts.fragment or parts.path or not (parts.scheme == "https" or (parts.scheme == "http" and local)):
        raise SystemExit("The account service needs an https:// address.")
    return url


def _verify_url(base: str, value) -> str:
    url = urllib.parse.urlsplit(value if isinstance(value, str) else "")
    service = urllib.parse.urlsplit(base)
    if (url.scheme, url.netloc) != (service.scheme, service.netloc) or url.query or url.fragment:
        return base + "/device"
    return url.geturl()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _call(state: dict, path: str, body: dict, who: str | None) -> dict:
    """One JSON request to the account service, signed with this computer's key unless `who` is None."""
    base = state["link"]["directory"]
    data = json.dumps(body, separators=(",", ":")).encode()
    headers = {"Content-Type": "application/json"}
    if who is not None:
        at, nonce = str(int(time.time())), _b64(secrets.token_bytes(16))
        host = urllib.parse.urlsplit(base).netloc.lower()
        full = urllib.parse.urlsplit(base).path.rstrip("/") + path
        headers.update({"Gyoza-Instance": who, "Gyoza-Time": at, "Gyoza-Nonce": nonce,
                        "Gyoza-Signature": _b64(_key(state).sign(canonical("POST", full, host, at, nonce, data)))})
    try:
        opener = urllib.request.build_opener(_NoRedirect)
        with opener.open(urllib.request.Request(base + path, data, headers, method="POST"), timeout=5) as r:
            answer = json.loads(r.read(1_000_000) or b"{}")
            if not isinstance(answer, dict):
                raise Unreachable("Unexpected answer from the account service.")
            return answer
    except urllib.error.HTTPError as e:
        if e.code >= 500 or e.code == 429:
            raise Unreachable("The account service is not available.") from None
        try:
            answer = json.loads(e.read() or b"{}")
        except ValueError:
            answer = {}
        return {"_status": e.code, **(answer if isinstance(answer, dict) else {})}
    except (OSError, ValueError) as e:
        raise Unreachable(str(e)) from None


def _forget(state: dict) -> None:
    """Leaves the account here: no instance, no browsers, no pointer. The key goes too, so a new link starts fresh."""
    for k in ("instance", "enroll", "sessions", "resume", "key", "beat", "error"):
        state.pop(k, None)


def view() -> dict:
    """What Settings shows: the account, the code to confirm, and each signed-in browser and what it may do."""
    s = _read()
    link, inst, enroll = s.get("link") or {}, s.get("instance") or {}, s.get("enroll") or {}
    beat = s.get("beat") or 0
    relay = bool(link.get("tunnel"))
    return {"directory": link.get("directory", ""), "relay": relay, "relay_ready": bool(relay and certificate() and tunnel_runner()),
            "direct": bool(direct()) if inst else False,
            "linked": bool(inst), "account": (inst.get("account") or {}).get("name", ""), "name": inst.get("name", ""),
            "instance_id": inst.get("id", ""), "hostname": inst.get("hostname", ""),
            "code": enroll.get("user_code", "") if enroll.get("until", 0) > time.time() else "",
            "verify": enroll.get("verify_url", "") if enroll.get("until", 0) > time.time() else "",
            "interval": enroll.get("interval", 5),
            "reached": beat, "error": s.get("error", ""), "resume": s.get("resume"),
            "browsers": [{"id": b["id"], "label": b["label"], "grant": b.get("grant", ""), "ask": b.get("ask", ""),
                          "made": b["made"], "seen": b.get("seen", 0)} for b in s.get("sessions", [])]}


def active() -> bool:
    state = _read()
    return bool(state.get("instance") or (state.get("enroll") or {}).get("until", 0) > time.time())


def link(directory: str, name: str = "", tunnel: str = "", pin: str = "") -> dict:
    """Starts joining an account: the account service gives a code that you confirm while signed in."""
    url = _check_url(directory)
    label = " ".join((name or socket.gethostname().split(".")[0] or "This computer").split())[:40]

    def begin(s: dict) -> dict:
        if s.get("instance"):
            raise SystemExit("This computer is already on an account. Remove it first.")
        s["link"] = {"directory": url, "tunnel": tunnel.strip(), "pin": pin.strip()}
        if not s.get("key"):
            s["key"] = _b64(Ed25519PrivateKey.generate().private_bytes(
                serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption()))
        got = _call(s, "/v1/enroll/start", {"instance_pubkey": _public(s), "name": label}, None)
        if got.get("_status") or not got.get("enroll_id") or not got.get("user_code"):
            raise SystemExit("The account service turned the request down.")
        interval = max(5, int(got.get("interval") or 5))
        s["enroll"] = {"id": got["enroll_id"], "user_code": got["user_code"], "verify_url": _verify_url(url, got.get("verify_url")),
                       "until": time.time() + int(got.get("expires_in") or 600), "interval": interval, "name": label}
        return s
    try:
        _change(begin)
    except Unreachable:
        raise SystemExit("Could not reach the account service. Check the address and your connection.") from None
    from . import devices

    devices.keep()
    return view()


def poll() -> dict:
    """Asks whether you confirmed the code yet. Once you did, this computer is on your account."""
    def step(s: dict) -> None:
        e = s.get("enroll")
        if not e:
            return
        if e["until"] < time.time():
            s.pop("enroll")
            return
        if time.time() - e.get("polled", 0) < e["interval"]:
            return
        got = _call(s, "/v1/enroll/poll", {"enroll_id": e["id"]}, f"enroll:{e['id']}")
        e["polled"] = time.time()
        if got.get("status") == "approved" and got.get("instance_id"):
            s["instance"] = {"id": got["instance_id"], "label": got.get("label", ""), "hostname": got.get("hostname", ""),
                             "account": got.get("account") or {}, "name": e.get("name", "")}
            s.pop("enroll")
            s["sessions"] = []
        elif got.get("status") in ("expired", "denied") or got.get("_status") == 410:
            s.pop("enroll")
    try:
        _change(step)
    except Unreachable:
        pass
    return view()


def unlink() -> dict:
    """Takes this computer off the account. Every signed-in browser loses it at once."""
    def leave(s: dict) -> None:
        inst = s.get("instance")
        retired = True
        if inst and s.get("link"):
            try:
                answer = _call(s, f"/v1/instances/{inst['id']}/leave", {}, inst["id"])
                retired = bool(answer.get("removed") or answer.get("error") == "instance_revoked")
            except Unreachable:
                retired = False
        _forget(s)
        if not retired:
            s["error"] = "Access stopped here. Remove the computer from your account page to clear its listing there."
    _change(leave)
    return view()


def _version() -> str:
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version("gyoza")
    except PackageNotFoundError:
        return "0"


def direct() -> list[str]:
    """The HTTPS addresses a browser on your network or tailnet can use to reach this computer without the relay."""
    from . import devices

    away = devices.tailnet()
    return [f"https://{away[1]}:{devices.TLS_PORT}"] if len(away) > 1 and away[1] and devices._tls_up(away[0]) else []


def certificate() -> tuple[Path, Path] | None:
    """The certificate for this computer's relay name, made on this computer; its private key never leaves it."""
    base = Path.home() / ".gyoza"
    cert, key = base / "account.crt", base / "account.key"
    return (cert, key) if cert.is_file() and key.is_file() and cert.stat().st_size and key.stat().st_size else None


def tunnel_runner():
    """The relay connection, when the transport package is installed; None means direct addresses only."""
    from .tunnel import run

    return run


def sign(data: bytes) -> bytes:
    """Signs with this computer's account key, so the key never leaves this process."""
    return _key(_read()).sign(data)


def heartbeat() -> dict:
    """Tells the account service this computer is awake and how to reach it, and learns which browsers were signed out."""
    def beat(s: dict) -> None:
        inst = s.get("instance")
        if not inst:
            return
        relay = bool((s.get("link") or {}).get("tunnel") and certificate() and tunnel_runner())
        body = {"version": _version(), "reach": {"relay": relay, "direct": direct()}}
        resume = s.get("resume")
        body["resume"] = {"thread": resume["thread"], "at": resume["at"]} if resume and time.time() - resume["at"] < 1800 else None
        try:
            got = _call(s, f"/v1/instances/{inst['id']}/heartbeat", body, inst["id"])
        except Unreachable as e:
            s["error"] = f"Could not reach the account service: {e}"
            return
        if got.get("instance_revoked"):
            _forget(s)
            s["error"] = "This computer was removed from your account."
            return
        if got.get("_status"):
            s["error"] = "The account service turned this computer's heartbeat down."
            return
        gone = set(got.get("revoked_sessions") or [])
        s["sessions"] = [b for b in s.get("sessions", []) if b["session"] not in gone]
        if body["resume"] and "resume_accepted" in got:
            s["resume"]["accepted"] = bool(got["resume_accepted"])
        elif not body["resume"]:
            s.pop("resume", None)
        if got.get("name"):
            inst["name"] = str(got["name"])[:40]
        s["beat"], s["error"] = time.time(), ""
    _change(beat)
    return view()


def tick() -> None:
    """One pass of the loop the device server runs: finish joining, then the heartbeat."""
    s = _read()
    if s.get("enroll"):
        poll()
    if _read().get("instance"):
        heartbeat()


def loop(stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            tick()
        except Exception:  # the next pass tries again; a bad answer must not stop the device server
            pass
        stop.wait(BEAT)


def hostname() -> str:
    return ((_read().get("instance") or {}).get("hostname") or "").lower()


def _introspect(s: dict, body: dict) -> dict:
    inst = s["instance"]
    got = _call(s, "/v1/introspect", body, inst["id"])
    if got.get("removed"):
        _forget(s)
        return {"active": False}
    mine = (inst.get("account") or {}).get("id")
    if got.get("_status") or not got.get("active") or got.get("instance_id") != inst["id"] or (mine and got.get("account_id") != mine):
        return {"active": False}
    return got


def _resume_target(state: dict, pointer) -> str:
    resume = state.get("resume") or {}
    if isinstance(pointer, str) and pointer == resume.get("thread") and time.time() - resume.get("at", 0) < 1800:
        return resume.get("local", "")
    return ""


def _cache(got: dict, now: float) -> float:
    """How long one answer may be trusted: the service's limit, and never more than CACHE."""
    exp = got.get("exp")
    return max(0, min(CACHE, float(exp) - now)) if isinstance(exp, (int, float)) else 0


def arrive(code: str, user_agent: str) -> str:
    """Trades the one-time code a signed-in browser brought for a cookie on this computer. Returns nothing if the
    code is wrong, used, old or for another computer. The browser can do nothing here until you approve it."""
    from . import devices

    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", code):
        return ""
    secret = secrets.token_urlsafe(32)

    def take(s: dict) -> str:
        if not s.get("instance"):
            return ""
        got = _introspect(s, {"code": code})
        if not got.get("active") or not got.get("session_id"):
            return ""
        now = time.time()
        browsers = s.setdefault("sessions", [])
        old = next((b for b in browsers if b["session"] == got["session_id"]), None)
        if old:
            old.update(hash=_hash(secret), seen=now, checked=now, ok=now, resume=_resume_target(s, got.get("thread")))
        else:
            label = devices.device_name(user_agent)[:40]
            browsers.append({"id": secrets.token_hex(4), "hash": _hash(secret), "session": got["session_id"], "label": label,
                             "account": got.get("account_id", ""),
                             "grant": "", "ask": "view", "made": now, "seen": now, "checked": now, "ok": now,
                             "cache": _cache(got, now), "resume": _resume_target(s, got.get("thread"))})
        return secret
    return _change(take)


def visitor(secret: str, fresh: bool = False) -> dict | None:
    """The browser behind a cookie and what it may do now: `state` is "ok", "grace" (the account service is away and
    this browser was checked recently) or "offline" (a change was asked while it cannot be checked). None when it has no
    session here. `fresh` checks with the account service now, as every change does."""
    if not secret:
        return None
    want = _hash(secret)

    def check(s: dict):
        b = next((b for b in s.get("sessions", []) if secrets.compare_digest(b["hash"], want)), None)
        if not b or not s.get("instance"):
            return None
        now = time.time()
        if fresh or now - b.get("checked", 0) >= min(CACHE, b.get("cache", CACHE)):
            try:
                got = _introspect(s, {"session": b["session"]})
            except Unreachable:
                b["checked"] = now
                if fresh or now - b.get("ok", 0) > GRACE:
                    return {**b, "state": "offline", "until": b.get("ok", 0) + GRACE}
                return {**b, "state": "grace", "until": b.get("ok", 0) + GRACE}
            if not got.get("active") or got.get("session_id") != b["session"]:
                s["sessions"] = [x for x in s.get("sessions", []) if x is not b]
                return None
            b["checked"] = b["ok"] = now
            b["cache"] = _cache(got, now)
        elif b.get("ok", 0) < b.get("checked", 0):
            return {**b, "state": "grace" if now - b["ok"] <= GRACE else "offline", "until": b.get("ok", 0) + GRACE}
        if now - b.get("seen", 0) > 60:
            b["seen"] = now
        return {**b, "state": "ok"}
    return _change(check)


def ask(secret: str, grant: str) -> dict | None:
    """A browser asks you for more: shown on this computer for you to allow."""
    if grant not in GRANTS:
        raise ValueError("bad grant")
    want = _hash(secret)

    def put(s: dict):
        b = next((b for b in s.get("sessions", []) if secrets.compare_digest(b["hash"], want)), None)
        if b and b.get("grant") == "view" and grant == "control":
            b["ask"] = grant
            return b
        return None
    return _change(put)


def claim_send(secret: str, request_id: str) -> str:
    """Records an explicitly attempted send before it reaches the engine, including across restarts."""
    if not request_id or len(request_id) > 80:
        return "bad_request"
    want, now = _hash(secret), time.time()

    def take(s: dict) -> str:
        b = next((b for b in s.get("sessions", []) if secrets.compare_digest(b["hash"], want)), None)
        if not b or b.get("grant") != "control":
            return "control_required"
        sent = {k: at for k, at in b.get("sent", {}).items() if now - at < 86400}
        if request_id in sent:
            return "already_sent"
        if len(sent) >= 1000:
            return "send_limit"
        b["sent"] = {**sent, request_id: now}
        return ""
    return _change(take)


def allow(browser: str, grant: str) -> dict:
    """You let one browser view, or control, this computer. Only this computer's own screens can do this."""
    if grant not in GRANTS:
        raise SystemExit("Allow view or control.")

    def put(s: dict) -> None:
        b = next((b for b in s.get("sessions", []) if b["id"] == browser), None)
        if not b:
            raise SystemExit("That browser is no longer signed in.")
        if b.get("ask") != grant or (grant == "control" and b.get("grant") != "view"):
            raise SystemExit("That browser has not requested this access.")
        try:
            got = _introspect(s, {"session": b["session"]})
        except Unreachable:
            raise SystemExit("The account service could not verify this browser. Try again when it reconnects.") from None
        if not got.get("active") or got.get("session_id") != b["session"]:
            raise SystemExit("That browser is no longer signed in.")
        b["checked"] = b["ok"] = time.time()
        b["cache"] = _cache(got, b["ok"])
        b["grant"], b["ask"] = grant, ""
    _change(put)
    return view()


def limit(browser: str) -> dict:
    """Takes control back from a browser; it can still view."""
    def put(s: dict) -> None:
        for b in s.get("sessions", []):
            if b["id"] == browser and b.get("grant") == "control":
                b["grant"], b["ask"] = "view", ""
    _change(put)
    return view()


def drop(browser: str) -> dict:
    """Closes this computer to one browser. Signing in again starts over at asking."""
    _change(lambda s: s.update(sessions=[b for b in s.get("sessions", []) if b["id"] != browser]))
    return view()


def leave(secret: str) -> None:
    """A browser closes its own access here."""
    want = _hash(secret)
    _change(lambda s: s.update(sessions=[b for b in s.get("sessions", []) if not secrets.compare_digest(b["hash"], want)]))


def resume(thread: str | None) -> dict:
    """Puts one thread at the top of your account page on your other devices, or takes it away. Only an id leaves this
    computer; its title is shown only to browsers you approved."""
    if thread:
        from . import local

        if not local._file(thread):
            raise SystemExit("Only a saved thread can be opened on another device.")

    def put(s: dict) -> None:
        if not s.get("instance"):
            raise SystemExit("Add this computer to your account first.")
        s["resume"] = {"thread": secrets.token_urlsafe(24), "local": thread, "at": int(time.time())} if thread else None
    _change(put)
    heartbeat()
    return view()


def reads(args: list) -> bool:
    return (args == ["team"] or args[:2] == ["tickets", "list"] or (args[:2] == ["tickets", "prompts"] and len(args) == 3)
            or (len(args) > 1 and args[0] == "view" and isinstance(args[1], str) and args[1] in READ_COMMANDS))


def relay_server(known):
    """HTTPS for browsers that reach this computer through the relay: TLS ends here, with this computer's own
    certificate, on a port only this computer can open. None until the certificate exists."""
    import ssl

    from . import devices, web

    pair = certificate()
    if not pair or not hostname():
        return None
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    try:
        ctx.load_cert_chain(str(pair[0]), str(pair[1]))
        name = hostname()
        server = devices.Server(("127.0.0.1", 0), web.handler(known,
                                lambda host: host.lower().split(":")[0] == name, device=True, relay=True))
        server.socket = ctx.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    except (OSError, ssl.SSLError, ValueError):
        return None
    return server


def serve_relay(known, stop: threading.Event) -> None:
    """Keeps this computer reachable through the relay while it is on your account and a relay is set."""
    while not stop.is_set():
        s = _read()
        inst, link_ = s.get("instance") or {}, s.get("link") or {}
        run = tunnel_runner()
        server = relay_server(known) if inst and link_.get("tunnel") and run else None
        if not server:
            stop.wait(BEAT)
            continue
        threading.Thread(target=server.serve_forever, daemon=True).start()
        done = threading.Event()

        def watch() -> None:
            while not stop.is_set() and not done.is_set():
                if (_read().get("instance") or {}).get("id") != inst["id"]:
                    done.set()
                stop.wait(2)
            done.set()
        threading.Thread(target=watch, daemon=True).start()
        try:
            run(link_["tunnel"], link_.get("pin", ""), inst["id"], sign, server.server_address[:2], done, label=inst.get("label", ""))
        except Exception:  # a broken relay leaves direct addresses working; try again later
            pass
        done.set()
        server.shutdown()
        server.server_close()
        stop.wait(BEAT)


def peers(instance_id: str = "") -> list[dict]:
    """The other computers on your account, asked fresh from the account service each time, never from a copy."""
    s = _read()
    inst = s.get("instance")
    if not inst:
        raise PermissionError("This computer is not on an account.")
    got = _call(s, "/v1/peers", {"instance_id": instance_id} if instance_id else {}, inst["id"])
    if got.get("_status"):
        raise PermissionError("The account service refused to list your computers.")
    return [p for p in got.get("instances") or [] if isinstance(p, dict) and p.get("instance_id")]


def move_peers() -> list[dict]:
    mine = (_read().get("instance") or {}).get("id")
    return [{"id": p["instance_id"], "name": p.get("name") or p.get("hostname", ""), "online": p.get("online")}
            for p in peers() if p["instance_id"] != mine] if mine else []


def _verify(public: str, data: bytes, signature: str) -> bool:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    try:
        Ed25519PublicKey.from_public_bytes(_unb64(public)).verify(_unb64(signature), data)
        return True
    except (ValueError, InvalidSignature):
        return False


PEER_OPS = ("accept", "status", "release")
_PEER_NONCES: dict = {}
_PEER_LOCK = threading.Lock()


def peer_url(peer: dict) -> str:
    authority = peer.get("hostname", "")
    if not isinstance(authority, str) or not re.fullmatch(r"[a-z0-9.-]{1,253}", authority, re.IGNORECASE):
        raise ConnectionError("That computer has no verified address.")
    return f"https://{authority}"


def peer_context():
    import ssl

    return ssl.create_default_context()


class Channel:
    """Talks to another computer on your account, each side signing with its own key and checking the other against
    the account service. No browser cookie, agent key or paired-device key is used."""

    def post(self, dest: str, op: str, payload: dict) -> dict:
        if op not in PEER_OPS:
            raise ValueError("unknown op")
        s = _read()
        inst = s.get("instance")
        try:
            found = next((p for p in peers(dest) if p["instance_id"] == dest), None)
        except Unreachable:
            raise ConnectionError("The account service cannot be reached, so the other computer cannot be checked.") from None
        if not inst or not found or found["instance_id"] == inst["id"]:
            raise PermissionError("That computer is not on your account.")
        base, path = peer_url(found), f"/peer/v0/{op}"
        host = urllib.parse.urlsplit(base).netloc.lower()
        data = json.dumps(payload, separators=(",", ":")).encode()
        at, nonce = str(int(time.time())), _b64(secrets.token_bytes(16))
        headers = {"Content-Type": "application/json", "Gyoza-Instance": inst["id"], "Gyoza-Time": at, "Gyoza-Nonce": nonce,
                   "Gyoza-Signature": _b64(_key(s).sign(canonical("POST", path, host, at, nonce, data)))}
        try:
            opener = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=peer_context()))
            try:
                reply = opener.open(urllib.request.Request(base + path, data, headers, method="POST"), timeout=10)
            except urllib.error.HTTPError as e:
                reply = e
            with reply:
                status = reply.code
                body = reply.read(1_000_001)
                signer, sig, when = (reply.headers.get(k, "") for k in ("Gyoza-Instance", "Gyoza-Signature", "Gyoza-Time"))
        except OSError as e:
            raise ConnectionError(str(e)) from None
        if len(body) > 1_000_000 or signer != dest or not _verify(found["instance_pubkey"], canonical(f"RESPONSE {status}", path, host, when, nonce, body), sig):
            raise ConnectionError("The answer could not be verified as coming from that computer.")
        try:
            current = next((p for p in peers(dest) if p["instance_id"] == dest), None)
        except (Unreachable, PermissionError):
            raise ConnectionError("Could not revalidate the other computer after sending the request.") from None
        if not current or current.get("instance_pubkey") != found["instance_pubkey"]:
            raise ConnectionError("The other computer is no longer verified on this account.")
        if 400 <= status < 500:
            raise PermissionError(body.decode("utf-8", "replace")[:300])
        if not 200 <= status < 300:
            raise ConnectionError("That computer did not confirm the request.")
        try:
            return json.loads(body)
        except ValueError:
            raise ConnectionError("The other computer answered with something unreadable.") from None


def move_channel():
    """The channel moves and their results use. GYOZA_MOVE_CHANNEL=module:factory stands in for it in tests."""
    stand_in = os.environ.get("GYOZA_MOVE_CHANNEL", "")
    if stand_in:
        import importlib

        module, _, factory = stand_in.partition(":")
        return getattr(importlib.import_module(module), factory)()
    return Channel()


def peer_request(op: str, host: str, headers, body: bytes) -> tuple[int, bytes, dict]:
    """Checks a request from another computer on your account, hands it to moves, and signs the answer."""
    if op not in PEER_OPS:
        return 404, b"not found", {}
    s = _read()
    inst = s.get("instance")
    source, at, nonce = headers.get("Gyoza-Instance", ""), headers.get("Gyoza-Time", ""), headers.get("Gyoza-Nonce", "")
    if not inst or headers.get("Cookie") or headers.get("Authorization") or headers.get("X-Gyoza-Token"):
        return 401, b"peer_only", {}
    now = time.time()
    try:
        fresh = abs(now - int(at)) <= 60
    except ValueError:
        fresh = False
    if not fresh or len(nonce) != 22 or source == inst["id"]:
        return 401, b"bad_signature", {}
    try:
        found = next((p for p in peers(source) if p["instance_id"] == source), None)
    except (Unreachable, PermissionError):
        return 503, b"revalidation_required", {}
    path = f"/peer/v0/{op}"
    if not found or not _verify(found.get("instance_pubkey", ""), canonical("POST", path, host.lower(), at, nonce, body),
                                headers.get("Gyoza-Signature", "")):
        return 401, b"bad_signature", {}
    with _PEER_LOCK:
        for old in [k for k, t in _PEER_NONCES.items() if now - t > 120]:
            _PEER_NONCES.pop(old, None)
        if (source, nonce) in _PEER_NONCES:
            return 401, b"bad_signature", {}
        _PEER_NONCES[(source, nonce)] = now
    try:
        from . import move
    except ImportError:
        return 404, b"not found", {}
    status = 200
    mime = "application/json"
    try:
        payload = json.loads(body or b"{}")
        if not isinstance(payload, dict):
            raise ValueError()
        out = json.dumps(move.handle(op, source, payload)).encode()
    except PermissionError as e:
        status, out, mime = 403, str(e).encode()[:300], "text/plain; charset=utf-8"
    except ValueError:
        return 400, b"bad request", {}
    when = str(int(time.time()))
    return status, out, {"Content-Type": mime, "Gyoza-Instance": inst["id"], "Gyoza-Time": when,
                         "Gyoza-Signature": _b64(_key(s).sign(canonical(f"RESPONSE {status}", path, host.lower(), when, nonce, out)))}
