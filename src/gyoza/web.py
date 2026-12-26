"""`gyoza web`: the app's screens in a normal browser. A local server that serves app/ui and runs the
same `gyoza` commands the desktop app runs. Bound to 127.0.0.1, and every call needs the start token.
"""

from __future__ import annotations

import json
import secrets
import subprocess
import sys
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"
UI = APP / "web" / "dist" if (APP / "web" / "dist").is_dir() else APP / "ui"
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
         ".woff2": "font/woff2", ".png": "image/png"}

RUNNING: dict = {}  # chat messages in progress by the page's id for each, so Stop ends the right one

# Stands in for the desktop bridge: same invoke("gyoza"), invoke("chat"), ticket and thread calls, over HTTP.
SHIM = """<script>(() => {
  const q = new URLSearchParams(location.search);
  if (q.get("t")) { sessionStorage.setItem("gyoza-token", q.get("t")); history.replaceState(null, "", location.pathname + location.hash); }
  const call = (path, args) => fetch(path, { method: "POST", headers: { "X-Gyoza-Token": sessionStorage.getItem("gyoza-token") || "" }, body: JSON.stringify(args) });
  class Channel { onmessage() {} }
  const own = {
    tickets_list: ({ folder }) => ["tickets", "list", folder], tickets_add: ({ folder, title, body }) => ["tickets", "add", folder, title, body],
    tickets_set: ({ id, fields }) => ["tickets", "set", id, ...Object.entries(fields).map(([k, v]) => `${k}=${v}`)], tickets_begin: ({ id }) => ["tickets", "begin", id],
    threads_projects: ({ older }) => older ? ["view", "projects", "--all"] : ["view", "projects"], threads_live: () => ["view", "live"], threads_read: ({ id, since }) => ["view", "chat", id, String(since)],
  };
  async function invoke(cmd, opts = {}) {
    if (own[cmd]) return JSON.parse(await invoke("gyoza", { args: own[cmd](opts) }));
    const { args, input, onEvent, id } = opts;
    if (cmd === "reply") {
      const r = await call("/reply", [id, opts.message]);
      if (!r.ok) throw await r.text();
      return;
    }
    if (cmd === "stop") return call("/stop", [id || ""]);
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


def allowed(args: list) -> bool:
    """Only the commands the screens use."""
    if not args or not all(isinstance(a, str) for a in args):
        return False
    return (args[0] in ("view", "drop") or args[:2] == ["project", "add"] or args in (["export"], ["attach-image"], ["learning", "on"])
            or (args[0] == "open-url" and len(args) == 2)
            or (args[0] == "open" and len(args) in (3, 4))
            or (args[:2] == ["export", "--reveal"] and len(args) == 3)
            or args[:2] in (["agent", "new"], ["agent", "turn"], ["agent", "say"], ["agent", "model"], ["agent", "pause"],
                            ["agent", "resume"], ["agent", "set"])
            or (args[:2] in (["approve", "test"], ["approve", "live"]) and len(args) == 3)
            or (args[:1] == ["accounts"] and args[1:2] in (["add"], ["use"], ["remove"]))
            or args[:1] == ["teams"] or args in (["team"], ["team", "messages"], ["team", "read"])
            or (args[:2] == ["team", "send"] and len(args) >= 4)
            or args[:1] == ["workspace"] or (args[:1] == ["thread"] and len(args) >= 3) or (args[:1] == ["share"] and len(args) >= 4)
            or (args[:1] in (["scripts"], ["search"]) and len(args) == 2)
            or (args[:1] == ["tickets"] and args[1:2] in (["list"], ["add"], ["set"], ["delete"], ["begin"], ["end"], ["go"], ["prompts"], ["reply"], ["share"], ["sync"], ["people"]))
            or (args[:1] == ["teach"] and len(args) >= 3 and args[1] in ("remember", "wrong", "share"))
            or args in (["recurring", "on"], ["recurring", "off"]) or (args[:2] == ["recurring", "file"] and len(args) == 4)
            or (args[:2] == ["provider", "add"] and len(args) >= 6)
            or (args[:2] == ["provider", "remove"] and len(args) == 3)
            or args == ["git", "copies"]
            or (args[:2] == ["git", "remove"] and (len(args) == 3 or (len(args) == 5 and args[3] == "--confirm")))
            or (args[:2] == ["git", "branches"] and len(args) == 3)
            or (args[:2] == ["git", "setup"] and len(args) >= 3)
            or (args[:1] == ["git"] and len(args) >= 3 and args[1] in ("copy", "selected", "pr-status", "undo", "commit", "credit", "pr", "merge", "update", "checkpoint", "rewind"))
            or (args[:1] == ["connectors"] and (
                (args[1:2] == ["add"] and len(args) == 5) or (args[1:2] in (["remove"], ["on"], ["off"]) and len(args) == 4)
                or (args[1:2] == ["login"] and len(args) == 4))))


def gyoza(args: list[str], **kw) -> subprocess.Popen:
    return subprocess.Popen([sys.executable, "-m", "gyoza.cli", *args], **kw)


def handler(token: str, port: int):
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send(self, code: int, body: bytes = b"", kind: str = "text/plain; charset=utf-8"):
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.headers.get("Host") not in hosts:
                return self.send(403, b"forbidden")
            path = (UI / self.path.split("?")[0].lstrip("/")).resolve()
            if path == UI:
                path = UI / "index.html"
            if not path.is_relative_to(UI) or not path.is_file():
                return self.send(404, b"not found")
            body = path.read_bytes()
            if path.name == "index.html":
                body = body.replace(b"<head>", b"<head>" + SHIM.encode(), 1)
            self.send(200, body, TYPES.get(path.suffix, "application/octet-stream"))

        def do_POST(self):
            if self.headers.get("Host") not in hosts or not secrets.compare_digest(self.headers.get("X-Gyoza-Token", ""), token):
                return self.send(403, b"forbidden")
            try:
                args = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"[]")
            except ValueError:
                return self.send(400, b"bad request")
            data = ""
            if self.path == "/api" and isinstance(args, dict):
                args, data = args.get("args"), str(args.get("input") or "")
            if self.path == "/api" and isinstance(args, list) and allowed(args):
                p = gyoza(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                out, err = p.communicate(data.encode())
                if p.returncode == 0:
                    return self.send(200, out)
                return self.send(500, (err.decode(errors="replace").strip().splitlines() or ["gyoza failed"])[-1].encode())
            if self.path == "/chat" and isinstance(args, list) and args and all(isinstance(a, str) for a in args):
                return self.stream(args[0], ["chat", *args[1:]])
            if self.path == "/connect" and isinstance(args, list) and len(args) == 3 and all(isinstance(a, str) for a in args):
                return self.stream(args[0], ["connect", *args[1:]])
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

        def stream(self, run: str, args: list[str]):
            """Passes each line a command prints to the page as it arrives."""
            p = gyoza(args, stdin=subprocess.PIPE if args[0] == "chat" else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            RUNNING[run] = p
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                for line in p.stdout:
                    self.wfile.write(line)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                p.terminate()  # the page closed; the chat process ends its agent too
            p.wait()
            RUNNING.pop(run, None)

    return Handler


def serve(port: int = 8790, open_browser: bool = True) -> int:
    if not (UI / "index.html").is_file():
        raise SystemExit(f"gyoza web needs the app's screens at {UI}. Run it from a copy of the gyoza repo.")
    token = secrets.token_urlsafe(24)
    server = ThreadingHTTPServer(("127.0.0.1", port), handler(token, port))
    url = f"http://127.0.0.1:{port}/?t={token}"
    print(f"Gyoza is at {url}  (Ctrl+C to stop)", flush=True)
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0
