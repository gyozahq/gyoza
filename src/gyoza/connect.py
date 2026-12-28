"""Installs an agent's own command line tool, or starts its own sign-in, so nobody needs a terminal.
The company's page handles the login and its tool keeps it. Gyoza never sees either."""

import os
import re
import sys
import urllib.parse
from pathlib import Path

from . import chat, run

STEPS = {
    "claude": {"install": "curl -fsSL https://claude.ai/install.sh | bash", "login": "claude auth login", "key": "claude auth login --console"},
    "codex": {"install": "curl -fsSL https://chatgpt.com/codex/install.sh | sh", "login": "codex login", "key": "codex login --with-api-key"},
    "grok": {"install": "curl -fsSL https://x.ai/cli/unified/install.sh | bash", "login": "grok login"},
}

ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
URL = re.compile(r"https?://[^\s<>\"']+")
CODE = re.compile(r"[A-Z0-9]{4}-[A-Z0-9]{4,5}")


def headless() -> bool:
    """No browser can open on this computer: a remote shell, or Linux with no display."""
    if os.environ.get("SSH_CONNECTION") or os.environ.get("SSH_TTY"):
        return True
    return sys.platform.startswith("linux") and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _sign_in(seen: dict):
    """Notes the address and one-time code each output line shows, and returns the sign-in event to send."""
    def watch(e):
        if e.get("t") != "out":
            return None
        text = e["text"] = ANSI.sub("", e.get("text", "")).replace("\r", "")
        changed = False
        for raw in URL.findall(text):
            link = raw.rstrip(".,;:")
            if (urllib.parse.urlsplit(link).hostname or "") in ("", "localhost", "127.0.0.1", "::1"):
                continue
            if link != seen.get("url"):
                seen["url"] = link
                changed = True
            code = (urllib.parse.parse_qs(urllib.parse.urlsplit(link).query).get("user_code") or [""])[0]
            if code and code != seen.get("code"):
                seen["code"] = code
                changed = True
            break
        word = text.strip()
        if CODE.fullmatch(word) and word != seen.get("code"):
            seen["code"] = word
            changed = True
        return {"t": "signin", **seen} if changed else None

    return watch


def step(tool: str, name: str, out=sys.stdout, remote: bool = False) -> int:
    """Runs one step, printing its lines as events. Stopping this process stops the step.
    Codex signs in with a one-time code when no browser on this computer can finish the sign-in."""
    if name not in STEPS.get(tool, {}):
        raise SystemExit("usage: gyoza connect claude|codex|grok install|login|key")
    cmd = STEPS[tool][name]
    if tool == "codex" and name == "login" and (remote or headless()):
        cmd = "codex login --device-auth"
    feed = None if name == "install" else sys.stdin  # a sign-in may ask for a code or a key
    watch = None if name == "install" else _sign_in({})
    return run.run(str(Path.home()), cmd, out, chat._env(), feed, watch)
