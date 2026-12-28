"""A phone pairs once, uses Gyoza within its limits, and stops working once removed."""

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest


def test_a_phone_pairs_once_and_can_be_removed(tmp_path, monkeypatch):
    from gyoza import devices, web

    monkeypatch.setattr(devices, "FILE", tmp_path / "devices.json")
    monkeypatch.setattr(devices, "keep", lambda: None)
    monkeypatch.setattr(devices, "address", lambda: "127.0.0.1")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(web, "APP", tmp_path / "none")  # a gyoza installed on its own, without the repo
    with pytest.raises(SystemExit, match="no screens"):
        devices.code()
    for folder in ("Gyoza.app", ".gyoza"):
        (tmp_path / folder).mkdir()
    (tmp_path / "Gyoza.app" / "index.html").write_text("<head>the app")
    (tmp_path / ".gyoza" / "screens").symlink_to(tmp_path / "Gyoza.app")
    server = ThreadingHTTPServer(("127.0.0.1", 0), None)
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
    code = devices.code()["url"].split("#")[1]
    assert post("/pair", ["wrong", "x"], "pair")[0] == 403
    status, key = post("/pair", [code, "iPhone"], "pair")
    assert status == 200 and post("/pair", [code, "x"], "pair")[0] == 403
    assert "the app" in urllib.request.urlopen(f"http://127.0.0.1:{port}/").read().decode()
    see = {"args": ["tickets", "list"]}
    assert post("/api", see, key)[0] == 200 and post("/api", see, "guess")[0] == 403
    assert post("/api", see, key, "outside.example")[0] == 403
    assert post("/api", {"args": ["devices", "code"]}, key) == (403, "Do this on your Mac.")
    assert post("/api", ["devices", "view"], key) == (403, "Do this on your Mac.")
    devices.remove(devices.view()["devices"][0]["id"])
    assert post("/api", see, key)[0] == 403
    server.shutdown()
