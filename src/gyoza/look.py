"""`gyoza look`: opens a page of an app running on this computer in a hidden browser, runs a script on it and
saves a picture. It lets the agent that reviews a ticket use the app instead of only reading its code."""

from __future__ import annotations

import base64
import json
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

BROWSERS = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"]
PICTURES = Path.home() / ".gyoza" / "proof"
NAME = "gyoza-look"
SIZES = {"desktop": (1440, 900), "phone": (390, 844)}


def browser() -> str:
    for name in BROWSERS:
        for root in (Path("/Applications"), Path.home() / "Applications"):
            if (path := root / f"{name}.app" / "Contents" / "MacOS" / name).is_file():
                return str(path)
    found = next(filter(None, map(shutil.which, ("google-chrome", "chromium", "chromium-browser", "microsoft-edge"))), "")
    if not found:
        raise SystemExit("No Chrome, Chromium, Edge or Brave was found on this computer.")
    return found


class _Page:
    """One tab, spoken to over a pair of pipes, so no port is opened."""

    def __init__(self, profile: str):
        down, self.out = os.pipe()
        self.back, up = os.pipe()
        cmd = [browser(), "--headless=new", "--remote-debugging-pipe", f"--user-data-dir={profile}", "--mute-audio",
               "--no-first-run", "--no-sandbox", "--use-mock-keychain", "--password-store=basic", "--disable-background-networking",
               # Everything but this computer goes to a proxy that is not there, so a page cannot send anything out.
               "--proxy-server=127.0.0.1:9", "--proxy-bypass-list=<-loopback>;localhost;127.0.0.1;[::1]",
               "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "about:blank"]
        self.process = subprocess.Popen(["/bin/sh", "-c", f'exec "$@" 3<&{down} 4>&{up}', "sh", *cmd], pass_fds=(down, up),
                                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(down)
        os.close(up)
        self.buffer, self.count, self.session, self.errors = b"", 0, "", []
        tab = next(t for t in self.ask("Target.getTargets")["targetInfos"] if t["type"] == "page")
        self.session = self.ask("Target.attachToTarget", targetId=tab["targetId"], flatten=True)["sessionId"]

    def ask(self, method: str, seconds: float = 30, **params) -> dict:
        self.count += 1
        message = {"id": self.count, "method": method, "params": params, **({"sessionId": self.session} if self.session else {})}
        os.write(self.out, json.dumps(message).encode() + b"\0")
        return self.read(seconds, self.count)

    def read(self, seconds: float, wanted: int = 0) -> dict:
        """Reads messages until the wanted answer, or until the time is up when none is wanted."""
        end = time.time() + seconds
        while (left := end - time.time()) > 0:
            while b"\0" in self.buffer:
                raw, self.buffer = self.buffer.split(b"\0", 1)
                got = json.loads(raw)
                if got.get("method") == "Runtime.exceptionThrown":
                    d = got["params"]["exceptionDetails"]
                    self.errors.append((d.get("exception", {}).get("description") or d.get("text", ""))[:300])
                if wanted and got.get("id") == wanted:
                    if "error" in got:
                        raise SystemExit(got["error"].get("message", "The browser refused."))
                    return got["result"]
            if select.select([self.back], [], [], left)[0]:
                if not (more := os.read(self.back, 1 << 20)):
                    raise SystemExit("The browser could not start here.")
                self.buffer += more
        if wanted:
            raise SystemExit("The page did not answer in time.")
        return {}


def look(url: str, picture: str, script: str = "", size: str = "desktop", wait: float = 3) -> dict:
    """Opens the page, runs the script (it may await), and saves what is on screen after it."""
    if urlparse(url).scheme not in ("http", "https") or urlparse(url).hostname not in ("localhost", "127.0.0.1", "::1"):
        raise SystemExit("Only pages of an app running on this computer can be opened.")
    with tempfile.TemporaryDirectory(prefix="gyoza-look-", ignore_cleanup_errors=True) as profile:
        page = _Page(profile)
        try:
            width, height = SIZES[size]
            page.ask("Runtime.enable")
            page.ask("Emulation.setDeviceMetricsOverride", width=width, height=height, deviceScaleFactor=1, mobile=size == "phone")
            if failed := page.ask("Page.navigate", url=url).get("errorText"):
                raise SystemExit(f"The page did not open: {failed}")
            page.read(wait)
            value = None
            if script:
                got = page.ask("Runtime.evaluate", 60, expression=script, awaitPromise=True, returnByValue=True)
                if "exceptionDetails" in got:
                    page.errors.append(got["exceptionDetails"].get("exception", {}).get("description", "The script failed.")[:300])
                value = got["result"].get("value")
                page.read(1)
            Path(picture).write_bytes(base64.b64decode(page.ask("Page.captureScreenshot", format="png")["data"]))
            from . import tickets

            try:
                tickets.picture_taken(os.getcwd(), str(Path(picture).resolve()))
            except (OSError, SystemExit):
                pass
            return {"result": value, "errors": page.errors, "picture": str(Path(picture).resolve())}
        finally:
            page.process.terminate()
            page.process.wait(10)


def flags(tool: str) -> list[str]:
    """What gives a reviewer the tool below. The browser runs outside the reviewer's sandbox, which cannot start one."""
    args, env = ["-P", "-m", "gyoza.cli", "look-tools"], {"PYTHONPATH": os.pathsep.join(filter(None, sys.path))}
    if tool == "claude":
        servers = {"mcpServers": {NAME: {"command": sys.executable, "args": args, "env": env}}}
        return ["--mcp-config", json.dumps(servers), "--allowedTools", f"mcp__{NAME}"]
    at = f"mcp_servers.{NAME}"
    return ["-c", f"{at}.command={json.dumps(sys.executable)}", "-c", f"{at}.args={json.dumps(args)}",
            "-c", f'{at}.default_tools_approval_mode="approve"',
            *(x for k, v in env.items() for x in ("-c", f"{at}.env.{k}={json.dumps(v)}"))]


def server():
    from mcp.server.mcpserver import Image, MCPServer

    s = MCPServer(NAME, instructions="Use the app you are reviewing.")

    @s.tool(name="look_at_page", description="Opens a page of an app you started on localhost in a hidden browser, runs "
            "`script` on it (JavaScript; it may await, click and type, and its value is returned) and shows you the "
            "screen after it. Each call starts on a fresh page. `size` is desktop or phone.")
    def look_at_page(url: str, script: str = "", size: str = "desktop"):
        PICTURES.mkdir(parents=True, exist_ok=True)
        try:
            got = look(url, str(PICTURES / f"{uuid.uuid4().hex}.png"), script, size if size in SIZES else "desktop")
        except (SystemExit, OSError) as e:
            return f"That did not work: {e}"
        return [json.dumps(got), Image(path=got["picture"])]

    return s
