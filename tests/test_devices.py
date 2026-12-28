"""A phone pairs once, uses Gyoza within its limits, and stops working once removed."""

import json
import os
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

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
    assert "the app" in urllib.request.urlopen(f"http://127.0.0.1:{port}/").read().decode()
    see = {"args": ["tickets", "list"]}
    assert post("/api", see, key)[0] == 200 and post("/api", see, "guess")[0] == 403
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
