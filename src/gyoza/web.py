"""`gyoza web`: the app's screens in a normal browser. A local server that serves app/web/dist and runs the
same `gyoza` commands the desktop app runs. Bound to 127.0.0.1, and every call needs the start token.
"""

from __future__ import annotations

import ipaddress
import json
import secrets
import ssl
import urllib.parse
import subprocess
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
         ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/manifest+json"}

RUNNING: dict = {}  # chat messages in progress by the page's id for each, so Stop ends the right one
BODY = 64_000_000  # the largest request: a pasted image or a saved file
BUILD = "npm --prefix app/web ci && npm --prefix app/web run build"

# Shown when the screens have not been built yet.
NEED_SCREENS = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gyoza</title><style>
:root { color-scheme: light dark } body { font: 17px system-ui; display: grid; place-content: center; min-height: 90vh; gap: 12px; padding: 24px; text-align: center }
h1 { font-size: 24px; margin: 0 } p { margin: 0; opacity: .7 } pre { font: 14px ui-monospace, monospace; margin: 0; padding: 12px 16px; border-radius: 10px; background: color-mix(in srgb, currentColor 8%, transparent) }
</style></head><body><h1>Build the screens</h1><p>In the gyoza folder, run:</p><pre>npm --prefix app/web ci &amp;&amp; npm --prefix app/web run build</pre></body></html>"""

# Stands in for the desktop bridge: same invoke("gyoza"), invoke("chat"), ticket and thread calls, over HTTP.
SHIM = """<script>(() => {
  window.__GYOZA_PAIRED__ = __PAIRED__;
  window.__GYOZA_HOST_SIGNIN__ = __HOST_SIGNIN__;
  window.__GYOZA_ACCOUNT__ = __ACCOUNT__;
  const q = new URLSearchParams(location.search);
  if (!window.__GYOZA_PAIRED__ && q.get("t")) { sessionStorage.setItem("gyoza-token", q.get("t")); history.replaceState(null, "", location.pathname + location.hash); }
  const call = async (path, args) => {
    const headers = window.__GYOZA_ACCOUNT__ ? {} : { "X-Gyoza-Token": localStorage.getItem("gyoza-device") || sessionStorage.getItem("gyoza-token") || "" };
    const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(args) });
    // Only a missing or stale key locks the page; a refused command answers 403 with its own reason.
    if (r.status === 403 && /^(forbidden|This device is not connected)/.test(await r.clone().text())) window.dispatchEvent(new Event("gyoza-unauthorized"));
    // A signed-in browser: signed out, waiting for approval again, or the account service cannot vouch for it now.
    if (window.__GYOZA_ACCOUNT__ && (r.status === 401 || (r.status === 403 && /^approval_required/.test(await r.clone().text())))) window.dispatchEvent(new Event("gyoza-account-closed"));
    if (window.__GYOZA_ACCOUNT__ && r.status === 503) window.dispatchEvent(new Event("gyoza-account-unverified"));
    return r;
  };
  class Channel { onmessage() {} }
  // Browsers leave this out on a plain network address.
  crypto.randomUUID ??= () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
  const own = {
    tickets_list: ({ folder }) => ["tickets", "list", folder], tickets_add: ({ folder, title, body }) => ["tickets", "add", folder, title, body],
    tickets_set: ({ id, fields }) => ["tickets", "set", id, ...Object.entries(fields).map(([k, v]) => `${k}=${v}`)], tickets_begin: ({ id }) => ["tickets", "begin", id],
    threads_projects: ({ older }) => older ? ["view", "projects", "--all"] : ["view", "projects"], threads_live: () => ["view", "live"], threads_read: ({ id, since }) => ["view", "chat", id, String(since)],
    usage_report: ({ since, until, project, tool }) => ["view", "usage", String(since), String(until), project || "", tool || ""],
  };
  async function invoke(cmd, opts = {}) {
    if (own[cmd]) return JSON.parse(await invoke("gyoza", { args: own[cmd](opts) }));
    const { args, input, onEvent, id } = opts;
    if (cmd === "reply") {
      const r = await call("/reply", [id, opts.message]);
      if (!r.ok) throw await r.text();
      return;
    }
    if (cmd === "stop") {
      const r = await call("/stop", [id || ""]);
      if (!r.ok) throw await r.text();
      return;
    }
    const live = cmd === "chat" || cmd === "connect";
    const r = await call(live ? "/" + cmd : "/api", live ? [id || "", ...args] : { args, input });
    if (!r.ok) throw (await r.text()) || `gyoza failed (${r.status})`;
    if (!live) return r.text();
    const read = r.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await read.read();
      buf += dec.decode(value || new Uint8Array(), { stream: !done });
      const lines = buf.split("\\n");
      buf = lines.pop();
      lines.forEach((l) => l && onEvent.onmessage(l));
      if (done) { if (buf) onEvent.onmessage(buf); return; }
    }
  }
  window.__TAURI__ = { core: { invoke, Channel } };
})();</script>
"""


# What a new device opens from its code. It pairs on a press, so a link preview cannot use the code up.
PAIR = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gyoza</title><style>
:root { color-scheme: light dark } body { font: 17px system-ui; display: grid; place-content: center; min-height: 90vh; gap: 16px; padding: 24px; text-align: center }
h1 { font-size: 24px; margin: 0 } p { margin: 0; opacity: .7 } button { font: inherit; padding: 12px 20px; border-radius: 12px; border: 0; background: #d9ff3d; color: #111 }
</style></head><body><h1>Use Gyoza here</h1><p>Your Mac keeps doing the work.</p><button>Connect this device</button><script>
document.querySelector("button").onclick = async (e) => {
  e.target.disabled = true;
  const ua = navigator.userAgent + " maxTouchPoints=" + (navigator.maxTouchPoints || 0);
  const r = await fetch("/pair", { method: "POST", headers: { "X-Gyoza-Token": "pair" }, body: JSON.stringify([location.hash.slice(1), ua]) });
  if (!r.ok) return document.querySelector("p").textContent = "This code was used or is too old. Make a new one on your Mac.";
  localStorage.setItem("gyoza-device", await r.text());
  location.replace("/");
};
</script></body></html>"""


# What a signed-in browser sees here before you approve it on this computer: nothing from your work.
WAIT = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gyoza</title><style>
:root { color-scheme: light dark } body { font: 17px system-ui; display: grid; place-content: center; min-height: 90vh; gap: 14px; padding: 24px; text-align: center }
h1 { font-size: 22px; margin: 0 } p { margin: 0; opacity: .7 } button { font: inherit; padding: 10px 18px; border-radius: 12px; border: 1px solid #8884; background: none; color: inherit }
</style></head><body><h1 data-wait>Waiting for approval on __HOST__</h1><p>On __HOST__, open Settings, Devices and allow this browser. Nothing from your work is shown here until you do.</p>
<p>__WHO__</p><form method="post" action="/auth/leave"><button>Cancel</button></form><script>
setInterval(async () => { try { const r = await fetch("/auth/state", { cache: "no-store" }); const s = await r.json(); if (s.grant || s.state === "closed") location.replace("/"); } catch {} }, 2000);
</script></body></html>"""

# What a browser sees once it has no access here, without any of your work.
CLOSED = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gyoza</title><style>
:root { color-scheme: light dark } body { font: 17px system-ui; display: grid; place-content: center; min-height: 90vh; gap: 12px; padding: 24px; text-align: center }
h1 { font-size: 22px; margin: 0 } p { margin: 0; opacity: .7 }
</style></head><body><h1 data-closed>This browser has no access here</h1><p>__WHY__</p></body></html>"""


def _page(template: str, **values: str) -> bytes:
    import html

    out = template
    for name, value in values.items():
        out = out.replace(f"__{name}__", html.escape(value))
    return out.encode()


def local_network(port: int):
    """Accepts this Mac's own addresses only: private numbers, its .local name, and its Tailscale address and name."""
    from . import devices

    def ok(host: str) -> bool:
        name, _, at = (host or "").rpartition(":")
        if at != str(port):
            return False
        try:
            mine = ipaddress.ip_address(name).is_private
        except ValueError:
            mine = name.lower().endswith(".local")
        return mine or name.lower() in devices.tailnet()
    return ok


def repo_screens() -> Path | None:
    """The screens built in this clone at app/web/dist."""
    folder = APP / "web" / "dist"
    return folder.resolve() if (folder / "index.html").is_file() else None


def screens() -> Path | None:
    """The app's built screens: a repo copy's own, else the ones the installed app links to each time it opens."""
    if built := repo_screens():
        return built
    found = Path.home() / ".gyoza" / "screens"
    return found.resolve() if (found / "index.html").is_file() else None


def _team_messages(args: list) -> bool:
    """Team history, optionally narrowed to a thread or a page."""
    if args[:2] != ["team", "messages"]:
        return False
    rest = args[2:]
    while rest:
        if rest[0] in ("--thread", "--with", "--root") and len(rest) >= 2 and rest[1] and not rest[1].startswith("--"):
            rest = rest[2:]
        elif rest[0] in ("--limit", "--offset") and len(rest) >= 2 and rest[1].isdigit():
            rest = rest[2:]
        else:
            return False
    return True


def allowed(args: list) -> bool:
    """Only the commands the screens use."""
    if not args or not all(isinstance(a, str) for a in args):
        return False
    return (args[0] in ("view", "drop", "devices", "account") or args[:2] == ["project", "add"] or (args[:2] == ["project", "check"] and len(args) == 3)
            or (args[:1] == ["start"] and args[1:] in (["seen"], ["skipped"]))
            or args in (["export"], ["attach-image"], ["learning", "on"], ["learning", "off"])
            or (args[:2] == ["view", "pulls"] and (len(args) == 2 or args[2:] == ["--all"]))
            or (args[:2] in (["prs", "show"], ["prs", "review"]) and len(args) == 4)
            or (args[:2] == ["prs", "merge"] and len(args) >= 5)
            or (args[0] == "open-url" and len(args) == 2)
            or (args[0] == "open" and len(args) in (2, 3, 4))
            or (args[0] == "editor" and len(args) == 2)
            or (args[:2] == ["export", "--reveal"] and len(args) == 3)
            or args[:2] in (["agent", "new"], ["agent", "turn"], ["agent", "say"], ["agent", "model"], ["agent", "pause"],
                            ["agent", "resume"], ["agent", "set"])
            or (args[:2] in (["templates", "install"], ["templates", "share"]) and len(args) == 4)
            or (args[:2] == ["templates", "unshare"] and len(args) == 3)
            or (args[:2] in (["approve", "test"], ["approve", "live"]) and len(args) == 3)
            or (args[:1] == ["accounts"] and args[1:2] in (["add"], ["use"], ["remove"]))
            or args[:1] == ["teams"] or args in (["team"], ["team", "read"]) or (args[:3] == ["team", "read", "--from"] and (len(args) == 4 or (len(args) == 6 and args[4] == "--ids"))) or _team_messages(args)
            or (args[:2] == ["team", "send"] and len(args) >= 4) or (args[:2] == ["team", "wake"] and len(args) == 3)
            or (args[:2] == ["team", "history"] and len(args) == 4) or (args[:2] in (["team", "check"], ["team", "remove"]) and len(args) == 3)
            or args[:1] == ["workspace"] or (args[:1] == ["thread"] and len(args) >= 3) or (args[:1] == ["share"] and len(args) >= 3)
            or (args[:1] in (["scripts"], ["search"]) and len(args) == 2)
            or (args[:1] == ["tickets"] and args[1:2] in (["list"], ["add"], ["set"], ["delete"], ["begin"], ["end"], ["go"], ["prompts"], ["reply"], ["share"], ["sync"], ["people"]))
            or (args[:1] == ["teach"] and len(args) >= 3 and args[1] in ("remember", "wrong", "share"))
            or args in (["recurring", "on"], ["recurring", "off"]) or (args[:2] == ["recurring", "file"] and len(args) == 4)
            or (args[:2] in (["later", "add"], ["later", "cancel"]) and len(args) >= 3)
            or (args[:1] == ["budget"] and len(args) >= 3 and args[1] in ("ticket", "agent"))
            or (args[:2] == ["provider", "add"] and len(args) >= 6)
            or (args[:2] == ["provider", "remove"] and len(args) == 3)
            or args == ["git", "copies"]
            or (args[:2] == ["vault", "list"] and len(args) <= 3)
            or (args[:2] in (["vault", "set"], ["vault", "remove"]) and len(args) >= 3)
            or (args[:2] == ["git", "remove"] and (len(args) == 3 or (len(args) == 5 and args[3] == "--confirm")))
            or (args[:2] == ["git", "branches"] and len(args) == 3)
            or (args[:2] == ["git", "setup"] and len(args) >= 3)
            or (args[:2] == ["git", "save"] and len(args) == 4)
            or (args[:1] == ["git"] and len(args) >= 3 and args[1] in ("copy", "selected", "pr-status", "undo", "commit", "credit", "pr", "merge", "update", "checkpoint", "rewind"))
            or (args[:2] == ["ci", "pr"] and len(args) in (3, 4))
            or (args[:1] == ["connectors"] and (
                (args[1:2] == ["add"] and len(args) == 5) or (args[1:2] in (["remove"], ["on"], ["off"]) and len(args) == 4)
                or (args[1:2] == ["login"] and len(args) == 4))))


def gyoza(args: list[str], **kw) -> subprocess.Popen:
    return subprocess.Popen([sys.executable, "-m", "gyoza.cli", *args], **kw)


def handler(known, host_ok, device: bool = False, host_signin: bool = False, relay: bool = False):
    """`known` says whether a key may use this server. A `device` is a paired phone or computer: it cannot do
    what is kept for the Mac, and an answer goes on when its screen locks."""
    from . import devices

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            if isinstance(self.request, ssl.SSLSocket):
                self.request.settimeout(15)
            super().setup()

        def log_message(self, *_):
            pass

        def send(self, code: int, body: bytes = b"", kind: str = "text/plain; charset=utf-8"):
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def secure(self) -> bool:
            return isinstance(self.connection, ssl.SSLSocket)

        def cookie(self) -> str:
            from . import account

            jar = {}
            for part in (self.headers.get("Cookie") or "").split(";"):
                k, _, v = part.strip().partition("=")
                jar.setdefault(k, v)
            return jar.get(account.COOKIE, "") if self.secure() else ""

        def set_cookie(self, value: str, gone: bool = False) -> str:
            from . import account

            return f"{account.COOKIE}={value}; Secure; HttpOnly; SameSite=Lax; Path=/" + ("; Max-Age=0" if gone else "")

        def credential_in_link(self) -> bool:
            from . import account

            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query, keep_blank_values=True)
            return any(k.lower() in account.CREDENTIALS for k in query)

        def same_origin(self) -> bool:
            return self.headers.get("Origin") == f"{'https' if self.secure() else 'http'}://{self.headers.get('Host')}"

        def html(self, code: int, body: bytes, cookie: str = ""):
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "same-origin")
            if cookie:
                self.send_header("Set-Cookie", cookie)
            self.end_headers()
            self.wfile.write(body)

        def account_state(self, visitor) -> dict:
            from . import account

            info = account.view()
            if not visitor:
                return {"state": "closed", "grant": ""}
            return {"state": visitor["state"], "grant": visitor.get("grant", ""), "ask": visitor.get("ask", ""),
                    "until": visitor.get("until", 0), "account": info["account"], "host": info["name"], "label": visitor["label"],
                    "resume": visitor.get("resume", "") if visitor.get("grant") and visitor["state"] != "offline" else ""}

        def do_GET(self):
            if not host_ok(self.headers.get("Host") or ""):
                return self.send(403, b"forbidden")
            if device and self.credential_in_link():
                return self.send(400, b"credential_in_url")
            if device and self.path.split("?")[0] == "/pair":
                if relay:
                    return self.send(404, b"not found")
                return self.send(200, PAIR.encode(), "text/html; charset=utf-8")
            if device and self.path.split("?")[0] == "/auth/handoff":
                return self.send(405, b"method not allowed")
            account_visitor = None
            if device and (self.cookie() or relay or self.path == "/auth/state"):
                from . import account

                if self.headers.get("Authorization"):
                    return self.send(401, b"bearer_not_accepted")
                account_visitor = account.visitor(self.cookie())
                route = self.path.split("?")[0]
                if route == "/auth/state":
                    return self.send(200, json.dumps(self.account_state(account_visitor)).encode(), "application/json")
                if not account_visitor:
                    if relay or self.cookie():
                        return self.html(401, _page(CLOSED, WHY="Open this computer again from your account page on a signed-in browser."),
                                         self.set_cookie("", gone=True) if self.cookie() else "")
                elif not account_visitor.get("grant"):
                    info = account.view()
                    return self.html(403, _page(WAIT, HOST=info["name"] or "your computer",
                                                WHO=f"Signed in as {info['account']} on {account_visitor['label']}."))
                elif account_visitor["state"] == "offline":
                    return self.html(503, _page(CLOSED, WHY="Your account could not be checked for a while, so this computer closed to "
                                                            "this browser. It opens again by itself once the check works."))
            ui = screens()
            if not ui:
                return self.send(200, NEED_SCREENS.encode(), "text/html; charset=utf-8")
            path = (ui / self.path.split("?")[0].lstrip("/")).resolve()
            if path == ui:
                path = ui / "index.html"
            if not path.is_relative_to(ui) or not path.is_file():
                return self.send(404, b"not found")
            body = path.read_bytes()
            if path.name == "index.html":
                shim = SHIM.replace("__PAIRED__", "true" if device else "false").replace("__HOST_SIGNIN__", "true" if host_signin else "false")
                shim = shim.replace("__ACCOUNT__", json.dumps(self.account_state(account_visitor)).replace("<", "\\u003c") if account_visitor else "null")
                body = body.replace(b"<head>", b"<head>" + shim.encode(), 1)
            self.send(200, body, TYPES.get(path.suffix, "application/octet-stream"))

        def do_POST(self):
            path = self.path.split("?")[0]
            if device and self.credential_in_link():
                return self.send(400, b"credential_in_url")
            if path.startswith("/hook/") and not relay:
                if not host_ok(self.headers.get("Host") or ""):
                    return self.send(403, b"forbidden")
                token = path[len("/hook/"):]
                if not token or "/" in token:
                    return self.send(403, b"forbidden")
                try:
                    size = max(0, min(int(self.headers.get("Content-Length") or 0), 100_000))
                    body = self.rfile.read(size).decode("utf-8", "replace")
                except (ValueError, OSError):
                    return self.send(400, b"bad request")
                from . import agents

                event = (self.headers.get("X-Gyoza-Event") or self.headers.get("X-GitHub-Delivery")
                         or self.headers.get("X-Event-Id") or "")
                try:
                    answer = agents.hook(token, body, event)
                except PermissionError:
                    return self.send(403, b"forbidden")
                return self.send(200, json.dumps(answer).encode(), "application/json")
            if device and path.startswith("/auth/"):
                return self.auth(path)
            if device and path.startswith("/peer/v0/"):
                return self.peer(path[len("/peer/v0/"):])
            key = self.headers.get("X-Gyoza-Token", "")
            pairing = device and self.path == "/pair" and key == "pair" and not relay
            visitor = None
            if device and not pairing and (relay or self.cookie()):
                if not host_ok(self.headers.get("Host") or ""):
                    return self.send(403, b"forbidden")
                visitor = self.signed_in()
                if not visitor:
                    return
            elif not host_ok(self.headers.get("Host") or "") or not (pairing or known(key)):
                return self.send(403, b"This device is not connected. Pair it again from your Mac." if device else b"forbidden")
            try:
                size = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self.send(400, b"bad request")
            if not 0 <= size <= (1000 if pairing else BODY):  # a pairing has no key yet, so it may send little
                return self.send(413, b"too big")
            try:
                args = json.loads(self.rfile.read(size) or b"[]")
            except ValueError:
                return self.send(400, b"bad request")
            if pairing:
                made = devices.pair(*args) if isinstance(args, list) and len(args) == 2 and all(isinstance(a, str) for a in args) else ""
                return self.send(200, made.encode()) if made else self.send(403, b"forbidden")
            if visitor:
                if not self.allowed_for(visitor, args):
                    return
            if device and self.path == "/push":
                if visitor:
                    return self.send(403, b"Notifications need a paired device.")
                if not isinstance(args, dict):
                    return self.send(400, b"bad request")
                try:
                    if args.get("action") == "info":
                        body = json.dumps(devices.push_info(key))
                    elif "subscription" in args:
                        sub = args["subscription"]
                        if sub is not None and not isinstance(sub, dict):
                            return self.send(400, b"bad request")
                        devices.push_save(key, sub)
                        body = json.dumps({"subscribed": sub is not None})
                    else:
                        return self.send(400, b"bad request")
                except ValueError as e:
                    return self.send(400, str(e).encode())
                return self.send(200, body.encode(), "application/json")
            data = ""
            if self.path == "/api" and isinstance(args, dict):
                args, data = args.get("args"), str(args.get("input") or "")
            if self.path == "/api" and isinstance(args, list) and args[:1] == ["move"]:
                if (device or not all(isinstance(a, str) for a in args) or not (
                        args == ["move", "peers"] or args[:2] in (["move", "list"], ["move", "back"]) and len(args) == 3
                        or args[:2] in (["move", "preview"], ["move", "out"]) and len(args) == 5)):
                    return self.send(403, b"Move is available only from the local computer.")
                p = gyoza(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                out, err = p.communicate(data.encode())
                return self.send(200, out) if p.returncode == 0 else self.send(409, err.strip())
            if self.path == "/api" and isinstance(args, list) and allowed(args):
                if device and devices.mac_only(args):
                    return self.send(403, b"Do this on your Mac.")
                p = gyoza(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                out, err = p.communicate(data.encode())
                if p.returncode == 0:
                    return self.send(200, out)
                return self.send(500, (err.decode(errors="replace").strip().splitlines() or ["gyoza failed"])[-1].encode())
            if self.path == "/chat" and isinstance(args, list) and args and all(isinstance(a, str) for a in args):
                return self.stream(args[0], ["chat", *args[1:]], visitor["secret"] if visitor else "")
            if (not visitor and self.path == "/connect" and isinstance(args, list) and len(args) == 3
                    and all(isinstance(a, str) for a in args)
                    and (not device or (host_signin and args[1:] in (["codex", "login"], ["grok", "login"])))):
                return self.stream(args[0], ["connect", *args[1:], *(["--remote"] if device else [])])
            if self.path == "/reply" and isinstance(args, list) and len(args) == 2 and isinstance(args[0], str) and isinstance(args[1], dict):
                p = RUNNING.get(args[0])
                if p and p.stdin:
                    try:
                        p.stdin.write((json.dumps(args[1]) + "\n").encode())
                        p.stdin.flush()
                        return self.send(200, b"")
                    except (OSError, ValueError):
                        pass
                return self.send(409, b"This chat has ended")
            if self.path == "/stop" and isinstance(args, list) and args:
                if RUNNING.get(args[0]):
                    RUNNING[args[0]].terminate()
                return self.send(200, b"")
            self.send(403, b"command not allowed")

        def auth(self, path: str):
            """A signed-in browser arriving with its one-time code, asking for control, or leaving."""
            from . import account

            if not host_ok(self.headers.get("Host") or ""):
                return self.send(403, b"forbidden")
            try:
                size = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self.send(400, b"bad request")
            if not 0 <= size <= 2000:
                return self.send(413, b"too big")
            body = self.rfile.read(size)
            if path == "/auth/handoff":
                if not self.secure() or self.headers.get_content_type() != "application/x-www-form-urlencoded":
                    return self.send(400, b"HTTPS form required")
                if self.headers.get("Origin") not in (account.view()["directory"], "null"):
                    return self.send(403, b"csrf")
                form = urllib.parse.parse_qs(body.decode("utf-8", "replace"))
                code = (form.get("code") or [""])[0]
                try:
                    made = account.arrive(code, self.headers.get("User-Agent", "")) if code else ""
                except account.Unreachable:
                    return self.html(503, _page(CLOSED, WHY="The account service could not verify this browser. Open this computer again when the service reconnects."))
                if not made:
                    return self.html(401, _page(CLOSED, WHY="This link was used, is too old, or is for another computer. "
                                                            "Open the computer again from your account page."))
                self.send_response(303)
                self.send_header("Location", "/")
                self.send_header("Set-Cookie", self.set_cookie(made))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if not self.same_origin():
                return self.send(403, b"csrf")
            secret = self.cookie()
            if path == "/auth/leave":
                if secret:
                    account.leave(secret)
                return self.html(200, _page(CLOSED, WHY="This browser disconnected. Open this computer from your account page to request access again."),
                                 self.set_cookie("", gone=True))
            if path == "/auth/ask":
                found = account.visitor(secret, fresh=True) if secret else None
                if not found:
                    return self.send(401, b"signed_out")
                if found["state"] != "ok":
                    return self.send(503, b"revalidation_required")
                try:
                    grant = json.loads(body or b"{}").get("grant")
                    found = account.ask(secret, grant) if secret else None
                except (ValueError, AttributeError):
                    return self.send(400, b"bad request")
                return self.send(200 if found else 403, json.dumps({"asked": bool(found)}).encode(), "application/json")
            return self.send(404, b"not found")

        def peer(self, op: str):
            """Another computer on your account, over its own signed channel: never a browser or an agent."""
            from . import account

            if not host_ok(self.headers.get("Host") or "") or not self.secure():
                return self.send(403, b"forbidden")
            try:
                size = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self.send(400, b"bad request")
            if not 0 <= size <= 1_000_000:
                return self.send(413, b"too big")
            code, body, headers = account.peer_request(op, self.headers.get("Host") or "", self.headers, self.rfile.read(size))
            self.send_response(code)
            for k, v in {"Content-Type": "text/plain; charset=utf-8", **headers}.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def signed_in(self):
            """The signed-in browser behind this request, or None after answering why it may not go on."""
            if self.headers.get("Authorization"):
                self.send(401, b"bearer_not_accepted")
                return None
            if not self.same_origin():
                self.send(403, b"csrf")
                return None
            return {"secret": self.cookie()}

        def allowed_for(self, visitor: dict, args) -> bool:
            """Checks a signed-in browser against what you allowed it here. A change is checked with the account service
            at that moment; reading may rely on a check from the last few seconds."""
            from . import account

            command = args.get("args") if self.path == "/api" and isinstance(args, dict) else None
            reading = isinstance(command, list) and all(isinstance(a, str) for a in command) and (account.reads(command) or _team_messages(command))
            found = account.visitor(visitor["secret"], fresh=not reading)
            if not found:
                self.send(401, b"signed_out")
                return False
            if found["state"] == "offline":
                self.send(503, b"revalidation_required")
                return False
            if not found.get("grant"):
                self.send(403, b"approval_required")
                return False
            if not reading and found["grant"] != "control":
                self.send(403, b"control_required: Ask for control, then allow it on the computer.")
                return False
            if self.path == "/chat" and isinstance(args, list) and len(args) >= 4 and all(isinstance(a, str) for a in args):
                blocked = "already_sent" if args[0] in RUNNING else account.claim_send(visitor["secret"], args[0])
                if blocked:
                    self.send({"already_sent": 409, "send_limit": 429, "control_required": 403}.get(blocked, 400), blocked.encode())
                    return False
            return True

        def stream(self, run: str, args: list[str], browser: str = ""):
            """Passes each line a command prints to the page as it arrives."""
            from . import account

            p = gyoza(args, stdin=subprocess.PIPE if args[0] in ("chat", "connect") else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            RUNNING[run] = p
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            gone = False
            for line in p.stdout:
                if gone:
                    continue  # a device that locked or lost the network finds the answer in the thread later
                if browser:
                    session = account.visitor(browser)
                    if not session or not session.get("grant") or session["state"] == "offline":
                        gone = True
                        continue
                try:
                    self.wfile.write(line)
                    self.wfile.flush()
                except OSError:
                    gone = True
                    if not device:
                        p.terminate()  # the page closed; the chat process ends its agent too
            p.wait()
            RUNNING.pop(run, None)

    return Handler


def serve(port: int = 8790, open_browser: bool = True) -> int:
    token = secrets.token_urlsafe(24)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), handler(
            lambda key: secrets.compare_digest(key.encode(), token.encode()), {f"127.0.0.1:{port}", f"localhost:{port}"}.__contains__))
    except OSError as e:
        raise SystemExit(f"Gyoza could not use port {port} ({e.strerror}). If it is already running, use the tab it "
                         "opened. Otherwise pick another with --port.") from None
    from . import host

    url = f"http://127.0.0.1:{port}/?t={token}"
    print(f"Gyoza is at {url}  (Ctrl+C to stop)", flush=True)
    if open_browser:
        webbrowser.open(url)
    stop = threading.Event()
    thread = threading.Thread(target=host.loop, args=(stop,), daemon=True)
    thread.start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        thread.join(timeout=5)
        server.server_close()
    return 0
