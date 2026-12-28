"""Installs an agent's own command line tool, or starts its own sign-in, so nobody needs a terminal.
The company's page handles the login and its tool keeps it. Gyoza never sees either."""

import sys
from pathlib import Path

from . import chat, run

STEPS = {
    "claude": {"install": "curl -fsSL https://claude.ai/install.sh | bash", "login": "claude auth login", "key": "claude auth login --console"},
    "codex": {"install": "curl -fsSL https://chatgpt.com/codex/install.sh | sh", "login": "codex login"},
    "grok": {"install": "curl -fsSL https://x.ai/cli/unified/install.sh | bash", "login": "grok login"},
}


def step(tool: str, name: str, out=sys.stdout) -> int:
    """Runs one step, printing its lines as events. Stopping this process stops the step."""
    if name not in STEPS.get(tool, {}):
        raise SystemExit("usage: gyoza connect claude|codex|grok install|login")
    feed = None if name == "install" else sys.stdin  # a sign-in may ask for a code
    return run.run(str(Path.home()), STEPS[tool][name], out, chat._env(), feed)
