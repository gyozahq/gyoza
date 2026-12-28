"""A phone pairs once, uses Gyoza within its limits, and stops working once removed."""

import json
import os
import threading
import urllib.error
import urllib.request

import pytest


def test_a_phone_pairs_once_and_can_be_removed(tmp_path, monkeypatch):
    from gyoza import devices, web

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
    with pytest.raises(SystemExit, match="no screens"):
        devices.code()
    for folder in ("Gyoza.app", ".gyoza"):
        (tmp_path / folder).mkdir()
    (tmp_path / "Gyoza.app" / "index.html").write_text("<head>the app")
    (tmp_path / ".gyoza" / "screens").symlink_to(tmp_path / "Gyoza.app")
    server = devices.Server(("127.0.0.1", 0), None)
    port = server.server_port
    server.RequestHandlerClass = web.handler(devices.known, web.local_network(port), device=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def post(path, body, key, host=f"127.0.0.1:{port}"):
        ask = urllib.request.Request(f"http://127.0.0.1:{port}{path}", json.dumps(body).encode(), {"X-Gyoza-Token": key, "Host": host})
        try:
            return 200, urllib.request.urlopen(ask).read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    devices.turn(True)
    url = devices.code()["url"]
    assert url.startswith("http://100.101.102.103:")
    code = url.split("#")[1]
    assert post("/pair", ["wrong", "x"], "pair")[0] == 403
    status, key = post("/pair", [code, "iPhone"], "pair")
    assert status == 200 and post("/pair", [code, "x"], "pair")[0] == 403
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
    assert all(post("/api", ["agent", "new", "x", "--goal=g", o], key)[0] == 403 for o in ('--connectors=["gmail"]', "--conn=[]", "--push=on", "--runs=9"))
    devices.remove(devices.view()["devices"][0]["id"])
    assert [post("/api", see, key, h)[0] for h in (f"127.0.0.1:{port}", *away)] == [403, 403, 403]
    server.shutdown()
