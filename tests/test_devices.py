"""A phone pairs once, uses Gyoza within its limits, and stops working once removed."""

import json
import os
import sys
import socket
import threading
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

import pytest


def test_a_phone_pairs_once_and_can_be_removed(tmp_path, monkeypatch, capsys):
    from gyoza import cli, devices, web

    monkeypatch.setattr(devices, "FILE", tmp_path / "devices.json")
    monkeypatch.setattr(devices, "keep", lambda: None)
    monkeypatch.setattr(devices, "address", lambda: "127.0.0.1")
    monkeypatch.setenv("HOME", str(tmp_path))
    tool = tmp_path / "tailscale"  # stands in for a running Tailscale
    status = {"BackendState": "Running", "Self": {"DNSName": "mac.tail1.ts.net.", "TailscaleIPs": ["100.101.102.103"]}}
    tool.write_text(f"#!/bin/sh\necho '{json.dumps(status)}'\n")
    tool.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}:{os.environ['PATH']}")
    monkeypatch.setattr(web, "APP", tmp_path / "none")  # a gyoza installed on its own, without the repo
    server = devices.Server(("127.0.0.1", 0), None)
    port = server.server_port
    server.RequestHandlerClass = web.handler(devices.known, web.local_network(port), device=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    # Without built screens there is no old fallback, only a plain page with the build command.
    page = urllib.request.urlopen(f"http://127.0.0.1:{port}/").read().decode()
    assert "Build the screens" in page and web.BUILD.replace("&", "&amp;") in page
    with pytest.raises(SystemExit, match="no screens"):
        devices.code()
    for folder in ("Gyoza.app", ".gyoza"):
        (tmp_path / folder).mkdir()
    (tmp_path / "Gyoza.app" / "index.html").write_text("<head>the app")
    (tmp_path / ".gyoza" / "screens").symlink_to(tmp_path / "Gyoza.app")

    def post(path, body, key, host=f"127.0.0.1:{port}"):
        ask = urllib.request.Request(f"http://127.0.0.1:{port}{path}", json.dumps(body).encode(), {"X-Gyoza-Token": key, "Host": host})
        try:
            return 200, urllib.request.urlopen(ask).read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    devices.turn(True)
    other = devices.Server(("127.0.0.1", 0), web.handler(lambda key: False, lambda host: True))  # `gyoza web`, not a device server
    threading.Thread(target=other.serve_forever, daemon=True).start()
    monkeypatch.setattr(devices, "PORT", other.server_port)
    with pytest.raises(SystemExit, match="Another program uses port"):
        devices.code()
    other.shutdown()
    monkeypatch.setattr(devices, "PORT", port)
    url = devices.code()["url"]
    assert url.startswith("http://100.101.102.103:")
    code = url.split("#")[1]
    assert post("/pair", ["wrong", "x"], "pair")[0] == 403
    for size in ("100000000", "-1"):  # before it pairs, a device may send only a little, and never a length below zero
        with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
            s.sendall(f"POST /pair HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Gyoza-Token: pair\r\nContent-Length: {size}\r\n\r\n".encode())
            assert s.recv(100).startswith(b"HTTP/1.0 413")
    phone_ua = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
                "Version/18.0 Mobile/15E148 Safari/604.1 maxTouchPoints=5")
    status, key = post("/pair", [code, phone_ua], "pair")
    assert status == 200 and post("/pair", [code, "x"], "pair")[0] == 403
    paired = devices.view()["devices"][0]
    assert paired["name"] == "iPhone · Safari"
    assert [devices.device_name(ua) for ua in (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 maxTouchPoints=5",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0",
        "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    )] == ["iPad · Chrome", "Windows · Edge", "Linux · Firefox"]
    capsys.readouterr()
    assert cli.main(["devices", "rename", paired["id"], "Work", "phone"]) == 0
    assert json.loads(capsys.readouterr().out)["devices"][0]["name"] == "Work phone"
    html = urllib.request.urlopen(f"http://127.0.0.1:{port}/").read().decode()
    assert "the app" in html and "usage_report" in html
    see = {"args": ["tickets", "list"]}
    assert post("/api", see, key)[0] == 200 and post("/api", see, "guess")[0] == 403
    usage_status, usage_body = post("/api", {"args": ["view", "usage", "0", "2000000000", "", ""]}, key)
    assert usage_status == 200 and "all" in json.loads(usage_body)
    away = [f"100.101.102.103:{port}", f"mac.tail1.ts.net:{port}"]
    assert [post("/api", see, key, h)[0] for h in away] == [200, 200]
    for host in (f"outside.example:{port}", f"other.tail1.ts.net:{port}", f"100.101.102.104:{port}"):
        assert post("/api", see, key, host)[0] == 403
    assert post("/api", {"args": ["devices", "code"]}, key) == (403, "Do this on your Mac.")
    assert post("/api", ["devices", "view"], key) == (403, "Do this on your Mac.")
    assert post("/api", ["agent", "model", "x", "opus"], key) == (403, "Do this on your Mac.")
    assert all(post("/api", ["agent", "new", "x", "--goal=g", o], key)[0] == 403 for o in ('--connectors=["gmail"]', "--conn=[]", "--model=opus", "--push=on", "--runs=9"))
    # A browser and a device may run only the commands the screens use.
    assert web.allowed(["tickets", "list"]) and web.allowed(["git", "save", "/app", "a.txt"])
    assert not web.allowed([]) and not web.allowed(["tickets", "list", 1])
    assert web.allowed(["vault", "set", "X"]) and not web.allowed(["git", "remove", "/app", "--force"])
    assert post("/api", ["vault", "set", "X"], key)[0] == 403
    assert post("/api", {"args": ["vault", "set", "X"]}, key)[0] == 403
    # Only the Mac may change accounts, connectors, providers, devices, workspace and other Mac-only work.
    assert all(devices.mac_only(cmd) for cmd in (
        ["accounts", "add", "claude", "work"], ["connectors", "add", "g", "cmd", "claude"], ["devices", "code"],
        ["import", "x"], ["learning", "on"], ["open", "x", "y"], ["open-url", "https://example.com"],
        ["provider", "remove", "p"], ["workspace", "rename", "x"], ["agent", "set", "a", "--push", "on"],
        ["agent", "model", "a", "opus"], ["agent", "new", "a", "--runs", "2"], ["agent", "new", "a", "--model", "opus"],
        ["team", "wake", "a", "https://x", "k"], ["team", "history", "a", "off"],
        ["prs", "merge", "/app", "1", "abc"], ["vault", "set", "X"], ["vault", "remove", "X"]))
    assert not any(devices.mac_only(cmd) for cmd in (
        ["tickets", "list"], ["view", "pulls"], ["prs", "show", "/app", "1"], ["prs", "review", "/app", "1"],
        ["vault", "list"], ["agent", "new", "a", "--goal", "g"], ["agent", "pause", "a"], ["agent", "turn", "a"],
        ["git", "save", "/app", "a.txt"], ["team", "send", "x", "y"]))
    assert post("/api", ["learning", "on"], key) == (403, "Do this on your Mac.")
    devices.remove(devices.view()["devices"][0]["id"])
    assert [post("/api", see, key, h)[0] for h in (f"127.0.0.1:{port}", *away)] == [403, 403, 403]
    server.shutdown()
    monkeypatch.setattr(devices, "tailnet", lambda: ())
    monkeypatch.setattr(devices, "address", lambda: "169.254.0.21")
    monkeypatch.setattr(web, "screens", lambda: tmp_path)
    with pytest.raises(SystemExit, match="tailscale up"):
        devices.code()
    assert devices.view()["address"] == ""


def test_host_runs_one_dispatch_and_serves_a_paired_device_headless(tmp_path, monkeypatch, capsys):
    from gyoza import devices, host, web

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(devices, "FILE", tmp_path / "devices.json")
    monkeypatch.setattr(devices, "keep", lambda: None)
    monkeypatch.setattr(devices, "tailnet", lambda: ())
    monkeypatch.setattr(devices, "address", lambda: "127.0.0.1")
    repo = tmp_path / "repo"
    dist = repo / "app" / "web" / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("<head>host screens")
    monkeypatch.setattr(web, "APP", repo / "app")
    server = host.start_server(0)
    port = server.server_port
    monkeypatch.setattr(devices, "PORT", port)
    calls, seen = [], {}

    def dispatch():
        calls.append("dispatch")
        printed = capsys.readouterr().out
        url = next(line.split("Pair a phone: ", 1)[1].split()[0] for line in printed.splitlines() if "Pair a phone: " in line)
        seen["url"] = url
        assert url.startswith(f"http://127.0.0.1:{port}/pair#")
        page = urllib.request.urlopen(f"http://127.0.0.1:{port}/").read().decode()
        assert "host screens" in page
        assert "window.__GYOZA_HOST_SIGNIN__ = true" in page
        pair = urllib.request.Request(
            f"http://127.0.0.1:{port}/pair", json.dumps([url.split("#", 1)[1], "iPhone"]).encode(),
            {"X-Gyoza-Token": "pair", "Host": f"127.0.0.1:{port}", "Content-Type": "application/json"})
        key = urllib.request.urlopen(pair).read().decode()
        assert key
        ask = urllib.request.Request(
            f"http://127.0.0.1:{port}/api", json.dumps(["tickets", "list"]).encode(),
            {"X-Gyoza-Token": key, "Host": f"127.0.0.1:{port}", "Content-Type": "application/json"})
        seen["api"] = json.loads(urllib.request.urlopen(ask).read().decode())

    monkeypatch.setattr(host, "dispatch", dispatch)
    monkeypatch.setattr(host, "ci_poll", lambda: calls.append("ci"))
    monkeypatch.setattr(host, "push_scan", lambda: calls.append("push"))
    monkeypatch.setattr(host, "keep_awake", lambda: None)
    assert host.run(server=server, once=True) == 0
    assert calls == ["dispatch", "ci", "push"]
    assert seen["url"].startswith(f"http://127.0.0.1:{port}/pair#") and isinstance(seen["api"], list)
    monkeypatch.setattr(devices, "tailnet", lambda: ())
    monkeypatch.setattr(host.shutil, "which", lambda name: None)
    text = "\n".join(host.preflight())
    assert "tailscale up" in text and "bwrap" in text and "cron" in text
    monkeypatch.setattr(devices, "tailnet", lambda: ("100.101.102.103",))
    monkeypatch.setattr(host.shutil, "which", lambda name: f"/usr/bin/{name}")
    assert host.preflight() == []
    config = tmp_path / "kf.toml"
    config.write_text('[env]\nKF_PERSON = "a@b.c"\n')
    monkeypatch.setenv("KF_CONFIG", str(config))
    monkeypatch.setattr(host, "_learning", {})
    monkeypatch.setattr(host.shutil, "which", lambda name: None)
    started = []
    class Done:
        def __init__(self, cmd, **kw):
            started.append(cmd[-1])
        def poll(self):
            return 0
    monkeypatch.setattr(host.subprocess, "Popen", Done)
    noon = datetime(2026, 1, 5, 12).timestamp()
    assert host.learn(noon) == ["watch"]
    assert host.learn(noon + 60) == []
    assert host.learn(noon + 900) == ["watch"]
    assert host.learn(datetime(2026, 1, 6, 3, 18).timestamp()) == ["run"]
    assert host.learn(datetime(2026, 1, 6, 3, 19).timestamp()) == ["watch"]
    assert started == ["watch", "watch", "run", "watch"]
    class Cron:
        stdout = "*/15 * * * * gyoza watch # gyoza daytime\n17 3 * * * kf run\n"
    monkeypatch.setattr(host.shutil, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(host.subprocess, "run", lambda *a, **kw: Cron())
    assert host.learn(datetime(2026, 1, 7, 4).timestamp()) == []
    config.write_text("[env]\n")
    monkeypatch.setattr(host.shutil, "which", lambda name: None)
    assert host.learn(datetime(2026, 1, 8, 4).timestamp()) == []


def test_host_prints_a_user_systemd_unit_without_installing_it_on_linux(tmp_path, monkeypatch, capsys):
    from gyoza import cli, host

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(host.shutil, "which", lambda name: None)
    assert host.keep_awake() is None
    assert cli.main(["host", "--systemd"]) == 0
    text = capsys.readouterr().out
    start = next(line for line in text.splitlines() if line.startswith("ExecStart="))
    assert start.endswith(" host")
    assert "WantedBy=default.target" in text and "Restart=always" in text
    assert not list(tmp_path.rglob("*.service"))


def test_push_sends_each_new_item_once_and_skips_removed_devices(tmp_path, monkeypatch):
    import base64
    import json
    import stat
    import urllib.request
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    from gyoza import devices, push, web

    monkeypatch.setattr(devices, "FILE", tmp_path / "devices.json")
    monkeypatch.setattr(push, "FILE", tmp_path / "push.json")
    monkeypatch.setattr(devices, "keep", lambda: None)
    monkeypatch.setattr(devices, "_up", lambda: True)  # its device server is running
    monkeypatch.setattr(devices, "address", lambda: "127.0.0.1")
    monkeypatch.setattr(devices, "tailnet", lambda: ())
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(web, "APP", tmp_path / "none")
    for folder in ("Gyoza.app", ".gyoza"):
        (tmp_path / folder).mkdir(exist_ok=True)
    (tmp_path / "Gyoza.app" / "index.html").write_text("<head>the app")
    (tmp_path / ".gyoza" / "screens").symlink_to(tmp_path / "Gyoza.app")

    received = []

    class PushEndpoint(BaseHTTPRequestHandler):
        fail = {"/flaky": 1}

        def log_message(self, *_):
            pass

        def do_POST(self):
            received.append((self.path, dict(self.headers), self.rfile.read(int(self.headers.get("Content-Length") or 0))))
            if self.fail.get(self.path):
                self.fail[self.path] -= 1
                self.send_response(503)
            else:
                self.send_response(201)
            self.end_headers()

    target = ThreadingHTTPServer(("127.0.0.1", 0), PushEndpoint)
    threading.Thread(target=target.serve_forever, daemon=True).start()

    def b64(data):
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

    def browser_keys():
        key = ec.generate_private_key(ec.SECP256R1())
        public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        return key, public, os.urandom(16)

    def subscription(key, public, auth, path):
        return {"endpoint": f"http://127.0.0.1:{target.server_port}/{path}", "keys": {"p256dh": b64(public), "auth": b64(auth)}}

    server = devices.Server(("127.0.0.1", 0), None)
    port = server.server_port
    server.RequestHandlerClass = web.handler(devices.known, web.local_network(port), device=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def post(path, body, key):
        ask = urllib.request.Request(f"http://127.0.0.1:{port}{path}", json.dumps(body).encode(), {"X-Gyoza-Token": key, "Host": f"127.0.0.1:{port}"})
        try:
            with urllib.request.urlopen(ask) as r:
                return r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    devices.turn(True)
    made = devices.code()
    assert not made["https"] and made["warning"].startswith("Plain HTTP over your network")
    code1 = made["url"].split("#")[1]
    key1 = post("/pair", [code1, "iPhone"], "pair")[1]
    key_ua1, pub1, auth1 = browser_keys()
    sub1 = subscription(key_ua1, pub1, auth1, "allowed")
    assert post("/push", {"subscription": sub1}, key1) == (200, '{"subscribed": true}')
    assert post("/push", {"action": "info"}, key1)[0] == 200
    info = json.loads(post("/push", {"action": "info"}, key1)[1])
    assert info == {"key": push.public_key(), "subscribed": True, "https": False}
    assert post("/push", {"subscription": {"endpoint": "bad", "keys": {}}}, key1)[0] == 400
    for bad in ("http://192.168.1.1/push", "https://10.0.0.1/push"):
        assert post("/push", {"subscription": {**sub1, "endpoint": bad}}, key1)[0] == 400
    assert stat.S_IMODE(push.FILE.stat().st_mode) == 0o600
    assert len(devices.push_targets()) == 1

    code2 = devices.code()["url"].split("#")[1]
    key2 = post("/pair", [code2, "iPad"], "pair")[1]
    key_ua2, pub2, auth2 = browser_keys()
    assert post("/push", {"subscription": subscription(key_ua2, pub2, auth2, "removed")}, key2) == (200, '{"subscribed": true}')
    assert len(devices.push_targets()) == 2
    second = next(d["id"] for d in devices.view()["devices"] if d["name"] == "iPad")
    devices.remove(second)
    assert len(devices.push_targets()) == 1
    assert not any("push" in d for d in json.loads(devices.FILE.read_text())["devices"] if d["id"] == second)

    item1 = {"key": "thread:claude:/tmp/a.jsonl:waiting", "title": "A thread is waiting", "body": "Fix the header", "url": "/#/thread/claude%3A%2Ftmp%2Fa.jsonl"}
    item2 = {"key": "ticket:GYOZA-3", "title": "Ticket needs your check", "body": "Check the page", "url": "/#/project/%2Fwork%2Fsite?ticket=GYOZA-3"}
    current = []
    monkeypatch.setattr(push, "needs", lambda: list(current))

    current[:] = [item1]
    assert len(push.notify_new()) == 1
    current[:] = [item1]
    assert push.notify_new() == []
    current[:] = [item1, item2]
    assert len(push.notify_new()) == 1
    asked = {"folder": "/work/site", "token": "t1", "id": "r1"}
    item3 = {"key": "prompt:t1", "title": "A thread needs permission", "body": "Bash", "url": "/#/needs?prompt=t1", "prompt": asked}
    current[:] = [item1, item2, item3]
    assert len(push.notify_new()) == 1
    assert [path for path, _, _ in received] == ["/allowed", "/allowed", "/allowed"]
    assert not [path for path, _, _ in received if path == "/removed"]

    def read_push(headers, body, key=key_ua1, public=pub1, auth=auth1):
        token = headers["Authorization"].split("t=")[1].split(",")[0]
        head, claims, signature = token.split(".")
        key_part = headers["Authorization"].split("k=")[1]
        verifier = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), push._unb64(key_part))
        raw = push._unb64(signature)
        verifier.verify(encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")),
                        f"{head}.{claims}".encode(), ec.ECDSA(hashes.SHA256()))
        assert json.loads(push._unb64(claims))["aud"] == f"http://127.0.0.1:{target.server_port}"
        salt, rest = body[:16], body[20:]
        as_pub = rest[1:1 + rest[0]]
        cipher = rest[1 + rest[0]:]
        shared = key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_pub))
        ikm = HKDF(hashes.SHA256(), 32, salt=auth, info=b"WebPush: info\x00" + public + as_pub).derive(shared)
        cek = HKDF(hashes.SHA256(), 16, salt=salt, info=b"Content-Encoding: aes128gcm\x00").derive(ikm)
        nonce = HKDF(hashes.SHA256(), 12, salt=salt, info=b"Content-Encoding: nonce\x00").derive(ikm)
        return json.loads(AESGCM(cek).decrypt(nonce, cipher, b"")[:-1])

    first = read_push(received[0][1], received[0][2])
    second_msg = read_push(received[1][1], received[1][2])
    assert first == {"title": item1["title"], "body": item1["body"], "url": item1["url"]}
    assert second_msg == {"title": item2["title"], "body": item2["body"], "url": item2["url"]}
    assert read_push(received[2][1], received[2][2]) == {"title": item3["title"], "body": item3["body"], "url": item3["url"], "prompt": asked}

    # A transient failure is retried for that device alone; a delivered notice is not sent twice.
    code3 = devices.code()["url"].split("#")[1]
    key3 = post("/pair", [code3, "Pixel"], "pair")[1]
    key_ua3, pub3, auth3 = browser_keys()
    assert post("/push", {"subscription": subscription(key_ua3, pub3, auth3, "flaky")}, key3) == (200, '{"subscribed": true}')
    flaky_id = next(d for d, sub in devices.push_targets() if str(sub.get("endpoint", "")).endswith("/flaky"))
    allowed_id = next(d for d, sub in devices.push_targets() if str(sub.get("endpoint", "")).endswith("/allowed"))
    item4 = {"key": "thread:claude:/tmp/b.jsonl:failed", "title": "A thread failed", "body": "Fix the tests", "url": "/#/thread/claude%3A%2Ftmp%2Fb.jsonl"}
    current[:] = [item4]
    first_try = push.notify_new()
    assert sorted((x["device"], x["status"]) for x in first_try) == sorted([(flaky_id, 503), (allowed_id, 201)])
    retry = push.notify_new()
    assert [(x["device"], x["key"], x["status"]) for x in retry] == [(flaky_id, item4["key"], 201)]
    assert push.notify_new() == []
    assert [path for path, _, _ in received].count("/flaky") == 2
    assert [path for path, _, _ in received].count("/allowed") == 4
    assert read_push(received[-1][1], received[-1][2], key_ua3, pub3, auth3) == {"title": item4["title"], "body": item4["body"], "url": item4["url"]}

    assert post("/push", {"subscription": None}, key1) == (200, '{"subscribed": false}')
    assert post("/push", {"subscription": None}, key3) == (200, '{"subscribed": false}')
    assert devices.push_targets() == []
    server.shutdown()
    target.shutdown()


def test_device_server_serves_tailscale_https_when_certificate_is_ready(tmp_path, monkeypatch):
    import datetime
    import ssl

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    from gyoza import devices, web

    monkeypatch.setattr(devices, "FILE", tmp_path / "devices.json")
    monkeypatch.setattr(web, "APP", tmp_path / "none")
    monkeypatch.setenv("HOME", str(tmp_path))
    for folder in ("Gyoza.app", ".gyoza"):
        (tmp_path / folder).mkdir(exist_ok=True)
    (tmp_path / "Gyoza.app" / "index.html").write_text("<head>the app")
    (tmp_path / ".gyoza" / "screens").symlink_to(tmp_path / "Gyoza.app")
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.datetime.now(datetime.timezone.utc)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "mac.tail1.ts.net")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now).not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("mac.tail1.ts.net")]), critical=False).sign(key, hashes.SHA256()))
    cert_file, key_file = tmp_path / "tailscale.crt", tmp_path / "tailscale.key"
    cert_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()))
    monkeypatch.setattr(devices, "tailnet", lambda: ("127.0.0.1", "mac.tail1.ts.net"))
    monkeypatch.setattr(devices, "certificate", lambda: (cert_file, key_file))
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        tls_port = s.getsockname()[1]
    monkeypatch.setattr(devices, "TLS_PORT", tls_port)
    monkeypatch.setattr(devices, "keep", lambda: None)
    monkeypatch.setattr(devices, "_up", lambda: True)  # its device server is running
    devices.turn(True)

    server = devices.tls_server(devices.known)
    assert server is not None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    ctx = ssl._create_unverified_context()
    ask = urllib.request.Request(f"https://127.0.0.1:{tls_port}/pair", headers={"Host": f"mac.tail1.ts.net:{tls_port}"})
    page = urllib.request.urlopen(ask, context=ctx).read().decode()
    assert "Use Gyoza here" in page
    made = devices.code()
    assert made["url"].startswith(f"https://mac.tail1.ts.net:{tls_port}/pair#") and made["https"] and not made["warning"]
    assert devices.view()["https"]
    server.shutdown()

    # With Tailscale on but no certificate yet, the link is plain HTTP and says how to turn HTTPS on.
    with monkeypatch.context() as m:
        m.setattr(devices, "_tls_up", lambda at: False)
        m.setattr(devices.time, "sleep", lambda s: None)
        made = devices.code()
    assert made["url"].startswith("http://127.0.0.1:") and not made["https"] and "HTTPS certificates" in made["warning"]
