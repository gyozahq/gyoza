"""Web Push to paired devices: one VAPID key pair, RFC 8291 payloads, and one notice per new need."""

from __future__ import annotations

import base64
import fcntl
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from . import agents, devices, local, report, tickets, vault

FILE = Path.home() / ".gyoza" / "push.json"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _read() -> dict:
    try:
        return json.loads(FILE.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def _write(state: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    new = FILE.with_suffix(".new")
    fd = os.open(new, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(state, f)
    os.chmod(new, 0o600)
    os.replace(new, FILE)


def _change(fn):
    """Applies `fn` to the saved state while no other process can, and returns what it returns."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = _read()
        out = fn(state)
        _write(state)
    return out


def _vapid() -> tuple[ec.EllipticCurvePrivateKey, bytes]:
    """The VAPID private key and public point, made once and kept for good."""
    state = _read()
    if state.get("private") and state.get("public"):
        private = ec.derive_private_key(int.from_bytes(_unb64(state["private"]), "big"), ec.SECP256R1())
        return private, _unb64(state["public"])

    def make(s: dict):
        if not s.get("private"):
            key = ec.generate_private_key(ec.SECP256R1())
            s["private"] = _b64(key.private_numbers().private_value.to_bytes(32, "big"))
            s["public"] = _b64(key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint))
        private = ec.derive_private_key(int.from_bytes(_unb64(s["private"]), "big"), ec.SECP256R1())
        return private, _unb64(s["public"])
    return _change(make)


def public_key() -> str:
    """The VAPID public key a browser needs to subscribe on this device."""
    return _b64(_vapid()[1])


def _authorization(endpoint: str) -> str:
    """The VAPID header for one push endpoint, signed fresh for its origin."""
    private, public = _vapid()
    parts = urllib.parse.urlsplit(endpoint)
    header = _b64(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    claims = _b64(json.dumps({"aud": f"{parts.scheme}://{parts.netloc}", "exp": int(time.time()) + 12 * 3600,
                              "sub": "https://github.com/gyozahq/gyoza"}, separators=(",", ":")).encode())
    signing = f"{header}.{claims}".encode()
    r, s = decode_dss_signature(private.sign(signing, ec.ECDSA(hashes.SHA256())))
    token = f"{header}.{claims}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"
    return f"vapid t={token}, k={_b64(public)}"


def encrypt(payload: bytes, p256dh: str, auth: str) -> bytes:
    """Encrypts one push payload into an aes128gcm body for the browser's subscription keys."""
    peer_bytes = _unb64(p256dh)
    if len(peer_bytes) != 65 or peer_bytes[0] != 4:
        raise ValueError("bad p256dh key")
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), peer_bytes)
    ephemeral = ec.generate_private_key(ec.SECP256R1())
    as_pub = ephemeral.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = ephemeral.exchange(ec.ECDH(), peer)
    secret = _unb64(auth)
    ikm = HKDF(algorithm=hashes.SHA256(), length=32, salt=secret, info=b"WebPush: info\x00" + peer_bytes + as_pub).derive(shared)
    salt = os.urandom(16)
    cek = HKDF(algorithm=hashes.SHA256(), length=16, salt=salt, info=b"Content-Encoding: aes128gcm\x00").derive(ikm)
    nonce = HKDF(algorithm=hashes.SHA256(), length=12, salt=salt, info=b"Content-Encoding: nonce\x00").derive(ikm)
    sealed = AESGCM(cek).encrypt(nonce, payload + b"\x02", b"")
    return salt + (4096).to_bytes(4, "big") + bytes([len(as_pub)]) + as_pub + sealed


def send(subscription: dict, item: dict) -> int:
    """Posts one encrypted notice. Returns the HTTP status, or 0 when it could not be sent."""
    endpoint = str(subscription.get("endpoint") or "")
    keys = subscription.get("keys") or {}
    notice = {"title": item["title"], "body": item.get("body", ""), "url": item["url"]}
    if item.get("prompt"):
        notice["prompt"] = item["prompt"]
    payload = json.dumps(vault.redact(notice), ensure_ascii=False).encode()
    try:
        body = encrypt(payload, str(keys.get("p256dh") or ""), str(keys.get("auth") or ""))
        request = urllib.request.Request(endpoint, data=body, method="POST", headers={
            "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
            "TTL": "86400", "Authorization": _authorization(endpoint),
        })
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status
    except urllib.error.HTTPError as e:
        return e.code
    except (OSError, ValueError):
        return 0


def _short(text: str, limit: int) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def _chat_title(title: str) -> str:
    """A thread's first message as a name, without the tags tools add."""
    text = " ".join(re.sub(r"<[^>]*>", " ", title or "").split())
    text = re.sub(r"^Review ticket (\S+) in this folder before it is merged.*", r"Review of \1", text)
    return text or "Pasted text"


def needs() -> list[dict]:
    """What newly needs the person: waiting or failed threads, stuck agents, and tickets for their check."""
    out: list[dict] = []
    now = time.time()
    try:
        views = agents.overview()
    except Exception:
        views = []
    led = {a["project"] for a in views if a.get("project") and not a.get("paused") and not a.get("closed")}
    for a in views:
        name = str(a.get("name") or "")
        url = f"/#/agent/{urllib.parse.quote(name, safe='')}"
        if a.get("doing"):
            continue
        if a.get("limit", 0) > now:
            out.append({"key": f"agent-limit:{name}", "title": "Agent at its limit",
                        "body": _short(f"{name} waits for its plan to reset.", 120), "url": url})
        elif a.get("error"):
            out.append({"key": f"agent-failed:{name}", "title": "Agent failed",
                        "body": _short(f"{name}: {str(a['error']).splitlines()[0]}", 120), "url": url})
    try:
        projects = local.projects()
    except Exception:
        projects = []
    chats = [c for p in projects for c in p.get("chats", [])]
    for c in sorted(chats, key=lambda x: -x.get("time", 0)):
        if c.get("archived") or c.get("state") not in ("waiting", "failed"):
            continue
        kind = c["state"]
        out.append({"key": f"thread:{c['id']}:{kind}",
                    "title": "A thread is waiting" if kind == "waiting" else "A thread failed",
                    "body": _short(_chat_title(c.get("title", "")), 120),
                    "url": f"/#/thread/{urllib.parse.quote(str(c['id']), safe='')}"})
    try:
        every = tickets.all_tickets()
    except Exception:
        every = []
    try:
        from . import live as livem

        waiting = livem.pending()
    except Exception:
        waiting = []
    seen = {item["url"] for item in out}
    for p in waiting:
        if p.get("chat"):
            url = f"/#/thread/{urllib.parse.quote(str(p['chat']), safe='')}"
        else:
            tick = next((t for t in every if t.get("copy") == p.get("folder")), None)
            url = (f"/#/project/{urllib.parse.quote(str(tick['project']), safe='')}?ticket={urllib.parse.quote(str(tick['id']), safe='')}"
                   if tick else f"/#/project/{urllib.parse.quote(str(p.get('folder') or ''), safe='')}")
        ask = p.get("t") != "question"
        if url in seen and not ask:
            continue
        if ask:
            out = [x for x in out if x["url"] != url]  # the request's own card replaces the thread's row
        if p.get("t") == "question":
            questions = p.get("questions") or []
            what = next((str(q.get("text") or "") for q in questions if q.get("text")), "A question")
            title = "A thread is waiting"
        else:
            what = str(p.get("name") or "Permission")
            title = "A thread needs permission"
        where = next((_chat_title(c.get("title", "")) for c in chats if c.get("id") == p.get("chat")), "")
        item = {"key": f"prompt:{p['token']}", "title": title,
                "body": _short((where + ": " if where else "") + what, 120), "url": url}
        if ask:
            # A tap opens this request's Allow and Deny card, and the notice's buttons answer it.
            item["url"] = f"/#/needs?prompt={urllib.parse.quote(str(p['token']), safe='')}"
            item["prompt"] = {"folder": str(p.get("folder") or ""), "token": str(p["token"]), "id": str(p.get("id") or "")}
        out.append(item)
        seen.add(url)
    for t in sorted(every, key=lambda x: -x.get("updated", 0)):
        note = str(t.get("note") or "")
        check = note.startswith("Your check:")
        if t.get("status") != "review" or (t.get("from") and not (t.get("copy") or check)) or (t.get("project") in led and not check):
            continue
        why = note[len("Your check:"):].strip() if check else "Finished, waiting for you to merge it or send it back"
        out.append({"key": f"ticket:{t['id']}",
                    "title": "Ticket needs your check" if check else "Ticket ready for you",
                    "body": _short(f"{t.get('title', '')}: {why}", 120),
                    "url": f"/#/project/{urllib.parse.quote(str(t['project']), safe='')}?ticket={urllib.parse.quote(str(t['id']), safe='')}"})
    return out + _reports(views, every, now)


def _reports(views: list[dict], every: list[dict], now: float) -> list[dict]:
    """The last day's report of each unattended run, once per run: what it ran, changed, reached and cost."""
    out = []
    for a in views:
        name = str(a.get("name") or "")
        r = next((x for x in reversed(a.get("log") or []) if x.get("kind") == "report"), None)
        if r and now - r.get("at", 0) < 86400:
            out.append({"key": f"report:agent:{name}:{r['at']}", "title": f"{name} finished a turn",
                        "body": _short(report.line(r), 160), "url": f"/#/agent/{urllib.parse.quote(name, safe='')}"})
    for t in every:
        r = t.get("report") or {}
        if r and now - r.get("at", 0) < 86400:
            out.append({"key": f"report:ticket:{t['id']}:{r['at']}",
                        "title": f"{t['id']} run {'finished' if r.get('ok') else 'stopped'}",
                        "body": _short(f"{t.get('title', '')}: {report.line(r)}", 160),
                        "url": f"/#/project/{urllib.parse.quote(str(t['project']), safe='')}?ticket={urllib.parse.quote(str(t['id']), safe='')}"})
    return out


def _delivered(targets: list[tuple[str, dict]]) -> dict[str, dict[str, str]]:
    """Each item key and device endpoint it has already reached, from the saved state."""
    saved = _read().get("active") or []
    if isinstance(saved, list):  # old state: every target had it
        return {key: {device: str(sub.get("endpoint") or "") for device, sub in targets} for key in saved}
    return {key: {str(d): str(e) for d, e in done.items()} for key, done in saved.items() if isinstance(done, dict)}


def notify_new() -> list[dict]:
    """Sends each item that is newly in the needs list to every device that allowed notifications.
    A failed send stays unsent, so the next call retries it; a delivered one is not sent again."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with FILE.with_suffix(".scan.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return []
        return _notify_new()


def _notify_new() -> list[dict]:
    targets = devices.push_targets()
    if not targets:
        return []
    items = needs()
    delivered = _delivered(targets)
    sent = []
    for item in items:
        key = item["key"]
        done = delivered.get(key, {})
        for device, subscription in targets:
            endpoint = str(subscription.get("endpoint") or "")
            if done.get(device) == endpoint:
                continue
            status = send(subscription, item)
            if status in (404, 410):
                devices.drop_push(device, endpoint)
            if 200 <= status < 300 or status in (404, 410):
                delivered.setdefault(key, {})[device] = endpoint
            sent.append({"device": device, "key": key, "status": status})
    keys = {item["key"] for item in items}
    _change(lambda s: s.update(active={key: done for key, done in delivered.items() if key in keys and done}))
    return sent
