"""Web Push to paired devices: one VAPID key pair, RFC 8291 payloads, and one notice per new need.
Everything here is standard-library Python so the minute loop sends without extra packages."""

from __future__ import annotations

import base64
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from . import agents, devices, local, tickets

FILE = Path.home() / ".gyoza" / "push.json"

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
A = P - 3
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
     0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)

SBOX = (
    0x63, 0x7C, 0x77, 0x7B, 0xF2, 0x6B, 0x6F, 0xC5, 0x30, 0x01, 0x67, 0x2B, 0xFE, 0xD7, 0xAB, 0x76,
    0xCA, 0x82, 0xC9, 0x7D, 0xFA, 0x59, 0x47, 0xF0, 0xAD, 0xD4, 0xA2, 0xAF, 0x9C, 0xA4, 0x72, 0xC0,
    0xB7, 0xFD, 0x93, 0x26, 0x36, 0x3F, 0xF7, 0xCC, 0x34, 0xA5, 0xE5, 0xF1, 0x71, 0xD8, 0x31, 0x15,
    0x04, 0xC7, 0x23, 0xC3, 0x18, 0x96, 0x05, 0x9A, 0x07, 0x12, 0x80, 0xE2, 0xEB, 0x27, 0xB2, 0x75,
    0x09, 0x83, 0x2C, 0x1A, 0x1B, 0x6E, 0x5A, 0xA0, 0x52, 0x3B, 0xD6, 0xB3, 0x29, 0xE3, 0x2F, 0x84,
    0x53, 0xD1, 0x00, 0xED, 0x20, 0xFC, 0xB1, 0x5B, 0x6A, 0xCB, 0xBE, 0x39, 0x4A, 0x4C, 0x58, 0xCF,
    0xD0, 0xEF, 0xAA, 0xFB, 0x43, 0x4D, 0x33, 0x85, 0x45, 0xF9, 0x02, 0x7F, 0x50, 0x3C, 0x9F, 0xA8,
    0x51, 0xA3, 0x40, 0x8F, 0x92, 0x9D, 0x38, 0xF5, 0xBC, 0xB6, 0xDA, 0x21, 0x10, 0xFF, 0xF3, 0xD2,
    0xCD, 0x0C, 0x13, 0xEC, 0x5F, 0x97, 0x44, 0x17, 0xC4, 0xA7, 0x7E, 0x3D, 0x64, 0x5D, 0x19, 0x73,
    0x60, 0x81, 0x4F, 0xDC, 0x22, 0x2A, 0x90, 0x88, 0x46, 0xEE, 0xB8, 0x14, 0xDE, 0x5E, 0x0B, 0xDB,
    0xE0, 0x32, 0x3A, 0x0A, 0x49, 0x06, 0x24, 0x5C, 0xC2, 0xD3, 0xAC, 0x62, 0x91, 0x95, 0xE4, 0x79,
    0xE7, 0xC8, 0x37, 0x6D, 0x8D, 0xD5, 0x4E, 0xA9, 0x6C, 0x56, 0xF4, 0xEA, 0x65, 0x7A, 0xAE, 0x08,
    0xBA, 0x78, 0x25, 0x2E, 0x1C, 0xA6, 0xB4, 0xC6, 0xE8, 0xDD, 0x74, 0x1F, 0x4B, 0xBD, 0x8B, 0x8A,
    0x70, 0x3E, 0xB5, 0x66, 0x48, 0x03, 0xF6, 0x0E, 0x61, 0x35, 0x57, 0xB9, 0x86, 0xC1, 0x1D, 0x9E,
    0xE1, 0xF8, 0x98, 0x11, 0x69, 0xD9, 0x8E, 0x94, 0x9B, 0x1E, 0x87, 0xE9, 0xCE, 0x55, 0x28, 0xDF,
    0x8C, 0xA1, 0x89, 0x0D, 0xBF, 0xE6, 0x42, 0x68, 0x41, 0x99, 0x2D, 0x0F, 0xB0, 0x54, 0xBB, 0x16,
)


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


def _vapid() -> tuple[int, bytes]:
    """The VAPID private scalar and public point, made once and kept for good."""
    state = _read()
    if state.get("private") and state.get("public"):
        return int.from_bytes(_unb64(state["private"]), "big"), _unb64(state["public"])

    def make(s: dict):
        if not s.get("private"):
            d = 1 + secrets.randbelow(N - 1)
            x, y = _point_mul(d, G)
            s["private"] = _b64(d.to_bytes(32, "big"))
            s["public"] = _b64(b"\x04" + x.to_bytes(32, "big") + y.to_bytes(32, "big"))
        return int.from_bytes(_unb64(s["private"]), "big"), _unb64(s["public"])
    return _change(make)


def public_key() -> str:
    """The VAPID public key a browser needs to subscribe on this device."""
    return _b64(_vapid()[1])


def _point_add(p: tuple[int, int] | None, q: tuple[int, int] | None) -> tuple[int, int] | None:
    if p is None:
        return q
    if q is None:
        return p
    x1, y1 = p
    x2, y2 = q
    if x1 == x2 and (y1 + y2) % P == 0:
        return None
    if p == q:
        slope = (3 * x1 * x1 + A) * pow(2 * y1, -1, P) % P
    else:
        slope = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (slope * slope - x1 - x2) % P
    return x3, (slope * (x1 - x3) - y1) % P


def _point_mul(k: int, point: tuple[int, int]) -> tuple[int, int]:
    result, add = None, point
    while k:
        if k & 1:
            result = _point_add(result, add)
        add = _point_add(add, add)
        k >>= 1
    if result is None:
        raise ValueError("point at infinity")
    return result


def _sign(private: int, data: bytes) -> tuple[int, int]:
    """One ES256 signature over SHA-256, returned as r and s."""
    e = int.from_bytes(hashlib.sha256(data).digest(), "big")
    while True:
        k = 1 + secrets.randbelow(N - 1)
        r = _point_mul(k, G)[0] % N
        s = pow(k, -1, N) * (e + r * private) % N
        if r and s:
            return r, min(s, N - s)


def _hmac(key: bytes, data: bytes) -> bytes:
    return hmac.new(key, data, hashlib.sha256).digest()


def _xtime(a: int) -> int:
    return ((a << 1) ^ 0x1B) & 0xFF if a & 0x80 else a << 1


def _aes_round_keys(key: bytes) -> list[bytes]:
    rcon = (0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36)
    words = [list(key[i:i + 4]) for i in range(0, 16, 4)]
    for i in range(4, 44):
        temp = list(words[i - 1])
        if i % 4 == 0:
            temp = [SBOX[temp[(j + 1) % 4]] ^ (rcon[i // 4 - 1] if j == 0 else 0) for j in range(4)]
        words.append([words[i - 4][j] ^ temp[j] for j in range(4)])
    return [bytes(sum(words[4 * r:4 * r + 4], [])) for r in range(11)]


def _aes_block(block: bytes, round_keys: list[bytes]) -> bytes:
    s = [block[i] ^ round_keys[0][i] for i in range(16)]
    for r in range(1, 11):
        s = [SBOX[b] for b in s]
        s = [s[r0 + 4 * ((c + r0) % 4)] for c in range(4) for r0 in range(4)]
        if r < 10:
            mixed = []
            for c in range(4):
                a0, a1, a2, a3 = s[4 * c:4 * c + 4]
                mixed += [_xtime(a0) ^ _xtime(a1) ^ a1 ^ a2 ^ a3, a0 ^ _xtime(a1) ^ _xtime(a2) ^ a2 ^ a3,
                          a0 ^ a1 ^ _xtime(a2) ^ _xtime(a3) ^ a3, _xtime(a0) ^ a0 ^ a1 ^ a2 ^ _xtime(a3)]
            s = mixed
        s = [s[i] ^ round_keys[r][i] for i in range(16)]
    return bytes(s)


def _gcm_mul(x: int, y: int) -> int:
    z, v = 0, y
    for i in range(128):
        if (x >> (127 - i)) & 1:
            z ^= v
        v = (v >> 1) ^ (0xE1000000000000000000000000000000 if v & 1 else 0)
    return z


def _gcm_encrypt(key: bytes, nonce: bytes, plain: bytes, aad: bytes) -> bytes:
    """AES-128-GCM: ciphertext followed by its 16-byte tag."""
    rk = _aes_round_keys(key)
    h = int.from_bytes(_aes_block(b"\0" * 16, rk), "big")
    j0 = nonce + b"\0\0\0\1"
    counter = 1
    out = bytearray()
    for at in range(0, len(plain), 16):
        counter = (counter + 1) & 0xFFFFFFFF
        stream = _aes_block(nonce + counter.to_bytes(4, "big"), rk)
        out += bytes(a ^ b for a, b in zip(plain[at:at + 16], stream))
    ghash, data = 0, aad + b"\0" * (-len(aad) % 16) + bytes(out) + b"\0" * (-len(out) % 16)
    for at in range(0, len(data), 16):
        ghash = _gcm_mul(ghash ^ int.from_bytes(data[at:at + 16], "big"), h)
    lengths = (len(aad) * 8).to_bytes(8, "big") + (len(out) * 8).to_bytes(8, "big")
    ghash = _gcm_mul(ghash ^ int.from_bytes(lengths, "big"), h)
    tag = bytes(a ^ b for a, b in zip(_aes_block(j0, rk), ghash.to_bytes(16, "big"), strict=True))
    return bytes(out) + tag


def encrypt(payload: bytes, p256dh: str, auth: str) -> bytes:
    """Encrypts one push payload into an aes128gcm body for the browser's subscription keys."""
    peer = _unb64(p256dh)
    secret = _unb64(auth)
    if len(peer) != 65 or peer[0] != 4:
        raise ValueError("bad p256dh key")
    x, y = int.from_bytes(peer[1:33], "big"), int.from_bytes(peer[33:], "big")
    if (y * y - (x * x * x + A * x + B)) % P:
        raise ValueError("bad p256dh key")
    d = 1 + secrets.randbelow(N - 1)
    ax, ay = _point_mul(d, G)
    as_pub = b"\x04" + ax.to_bytes(32, "big") + ay.to_bytes(32, "big")
    shared = _point_mul(d, (x, y))[0].to_bytes(32, "big")
    ikm = _hmac(_hmac(secret, shared), b"WebPush: info\x00" + peer + as_pub + b"\x01")
    salt = os.urandom(16)
    prk = _hmac(salt, ikm)
    cek = _hmac(prk, b"Content-Encoding: aes128gcm\x00\x01")[:16]
    nonce = _hmac(prk, b"Content-Encoding: nonce\x00\x01")[:12]
    sealed = _gcm_encrypt(cek, nonce, payload + b"\x02", b"")
    return salt + (4096).to_bytes(4, "big") + bytes([len(as_pub)]) + as_pub + sealed


def _authorization(endpoint: str) -> str:
    """The VAPID header for one push endpoint, signed fresh for its origin."""
    private, public = _vapid()
    parts = urllib.parse.urlsplit(endpoint)
    header = _b64(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    claims = _b64(json.dumps({"aud": f"{parts.scheme}://{parts.netloc}", "exp": int(time.time()) + 12 * 3600,
                              "sub": "https://github.com/gyozahq/gyoza"}, separators=(",", ":")).encode())
    signing = f"{header}.{claims}".encode()
    r, s = _sign(private, signing)
    token = f"{signing.decode()}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"
    return f"vapid t={token}, k={_b64(public)}"


def send(subscription: dict, item: dict) -> int:
    """Posts one encrypted notice. Returns the HTTP status, or 0 when it could not be sent."""
    endpoint = str(subscription.get("endpoint") or "")
    keys = subscription.get("keys") or {}
    payload = json.dumps({"title": item["title"], "body": item.get("body", ""), "url": item["url"]}, ensure_ascii=False).encode()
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
    for t in sorted(every, key=lambda x: -x.get("updated", 0)):
        note = str(t.get("note") or "")
        if t.get("status") != "review" or t.get("from") or (t.get("project") in led and not note.startswith("Your check:")):
            continue
        check = note.startswith("Your check:")
        why = note[len("Your check:"):].strip() if check else "Finished, waiting for you to merge it or send it back"
        out.append({"key": f"ticket:{t['id']}",
                    "title": "Ticket needs your check" if check else "Ticket ready for you",
                    "body": _short(f"{t.get('title', '')}: {why}", 120),
                    "url": f"/#/project/{urllib.parse.quote(str(t['project']), safe='')}?ticket={urllib.parse.quote(str(t['id']), safe='')}"})
    return out


def notify_new() -> list[dict]:
    """Sends each item that is newly in the needs list to every device that allowed notifications."""
    targets = devices.push_targets()
    if not targets:
        return []
    items = needs()
    active = set(_read().get("active") or [])
    fresh = [item for item in items if item["key"] not in active]
    _change(lambda s: s.update(active=[item["key"] for item in items]))
    sent = []
    for item in fresh:
        for device, subscription in targets:
            status = send(subscription, item)
            if status in (404, 410):
                devices.drop_push(device, str(subscription.get("endpoint") or ""))
            sent.append({"device": device, "key": item["key"], "status": status})
    return sent
