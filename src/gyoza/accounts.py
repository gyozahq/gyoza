"""Several accounts per agent, one of them in use. "main" is the sign-in the tool already has. Every
other account is a folder under ~/.gyoza/accounts/<tool>/<name> that holds its own login, made by the
tool's own login command. Chats, settings and instructions in it link to the main folder. Only the
person changes which account is in use. Gyoza never reads tokens.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path.home() / ".gyoza" / "accounts"
MAIN = "main"
TOOLS = ("claude", "codex")
FOLDER_VAR = {"claude": "CLAUDE_CONFIG_DIR", "codex": "CODEX_HOME"}
# A key or token in the environment would be used instead of the account's own login.
OVERRIDES = {"claude": ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"),
             "codex": ("OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN")}
CHATS = {"claude": "projects", "codex": "sessions"}
SHARED = {"claude": ("settings.json", "CLAUDE.md", "rules", "skills", "agents", "commands", "hooks", "plugins", "output-styles"),
          "codex": ("config.toml", "AGENTS.md", "rules", "skills", "prompts", "plugins")}
LOGIN = {"claude": ["claude", "auth", "login"], "codex": ["codex", "login"]}
LOGOUT = {"claude": ["claude", "auth", "logout"], "codex": ["codex", "logout"]}
ALL_MAIN = dict.fromkeys(TOOLS, MAIN)


def _main_setting(env, tool: str) -> str:
    """The person's own value of the folder variable, also inside a run that was given an account's folder."""
    value = env.get(FOLDER_VAR[tool], "")
    return env.get(f"MAIN_{FOLDER_VAR[tool]}", "") if value.startswith(f"{ROOT}{os.sep}") else value


def home(tool: str) -> Path:
    """The tool's own folder, where the main account lives."""
    return Path(_main_setting(os.environ, tool) or Path.home() / f".{tool}")


def folder(tool: str, name: str) -> Path:
    return ROOT / tool / name


def names(tool: str) -> list[str]:
    """The main account first, then the added ones."""
    return [MAIN, *sorted(p.name for p in (ROOT / tool).glob("*") if p.is_dir())]


def _chosen() -> dict:
    try:
        return json.loads((ROOT / "current.json").read_text())
    except (OSError, ValueError):
        return {}


def current(tool: str) -> str:
    """The account in use."""
    name = _chosen().get(tool, MAIN)
    return name if name in names(tool) else MAIN


def switch(tool: str, name: str) -> None:
    """Every run started from now on uses this account."""
    if tool not in TOOLS or name not in names(tool):
        raise SystemExit(f"No {tool} account {name}.")
    ROOT.mkdir(parents=True, exist_ok=True)
    tmp = ROOT / "current.tmp"
    tmp.write_text(json.dumps(_chosen() | {tool: name}))
    tmp.replace(ROOT / "current.json")


def _link(tool: str, name: str) -> None:
    """Points the account's chats and settings at the main ones, so any account can continue any thread."""
    main, own = home(tool), folder(tool, name)
    (main / CHATS[tool]).mkdir(parents=True, exist_ok=True)
    for item in (CHATS[tool], *SHARED[tool]):
        if (main / item).exists() and not (own / item).exists() and not (own / item).is_symlink():
            (own / item).symlink_to(main / item)


def use(env: dict, picked: dict | None = None) -> dict:
    """A copy of the environment that signs each tool in as the account in use, or as `picked` says."""
    env = dict(env)
    for tool in TOOLS:
        var, own = FOLDER_VAR[tool], _main_setting(env, tool)
        name = (picked or {}).get(tool) or current(tool)
        env.pop(var, None)
        if name == MAIN:
            if own:
                env[var] = own
            continue
        _link(tool, name)
        for key in OVERRIDES[tool]:
            env.pop(key, None)
        env |= {var: str(folder(tool, name)), f"MAIN_{var}": own}
    return env


def apply() -> None:
    """Sets the folder variables of this process, for code that reads them itself."""
    env = use(dict(os.environ))
    for var in FOLDER_VAR.values():
        for name in (var, f"MAIN_{var}"):
            if name in env:
                os.environ[name] = env[name]
            else:
                os.environ.pop(name, None)


def connector_args(tool: str, name: str) -> list[str]:
    """Claude keeps its connectors in the same file as its sign-in details, so an added account is
    pointed at the main file's connectors. Codex's are in config.toml, which is linked."""
    if tool != "claude" or name == MAIN:
        return []
    set_dir = _main_setting(os.environ, tool)
    path = (Path(set_dir) if set_dir else Path.home()) / ".claude.json"
    try:
        has = bool(json.loads(path.read_text()).get("mcpServers"))
    except (OSError, ValueError, AttributeError):
        has = False
    return ["--mcp-config", str(path)] if has else []


def _call(env: dict, args: list[str], timeout: int = 30) -> subprocess.CompletedProcess:
    args = [shutil.which(args[0], path=env.get("PATH")) or args[0], *args[1:]]
    try:
        return subprocess.run(args, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(args, 1, "", str(e))


def status(tool: str, name: str) -> tuple[bool, str]:
    """Whether the account is signed in, and who it is, as the tool's status command says."""
    from .chat import _env

    env = use(_env(), {tool: name})  # `use` replaces the account `_env` had set
    if tool == "codex":
        r = _call(env, ["codex", "login", "status"])
        said = r.stdout + r.stderr
        return "Logged in" in said or "API key configured" in said, "ChatGPT plan" if "ChatGPT" in said else ("API key" if "API key configured" in said else "")
    try:
        d = json.loads(_call(env, ["claude", "auth", "status"]).stdout)
    except ValueError:
        return False, ""
    return bool(d.get("loggedIn")), " · ".join(x for x in (d.get("email"), d.get("subscriptionType")) if x)


def add(tool: str, name: str) -> dict:
    """Makes the account's folder and runs the tool's own login in it, which opens the browser."""
    from .chat import _env

    if tool not in TOOLS or name == MAIN or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,20}", name):
        raise SystemExit("Account name: lowercase letters, digits and dashes, and not 'main'.")
    own = folder(tool, name)
    new = not own.exists()
    own.mkdir(parents=True, exist_ok=True)
    r = _call(use(_env(), {tool: name}), LOGIN[tool], timeout=600)
    signed_in, who = status(tool, name)
    if not signed_in:
        if new:
            shutil.rmtree(own)
        said = (r.stderr or r.stdout).strip().splitlines()
        raise SystemExit(f"Sign-in did not finish. {said[-1] if said else ''}".strip())
    return {"name": name, "who": who}


def remove(tool: str, name: str) -> None:
    """Signs the account out and deletes its folder. Linked chats and settings stay."""
    from .chat import _env

    if tool not in TOOLS or name == MAIN or name not in names(tool):
        raise SystemExit(f"No account {name} to remove.")
    _call(use(_env(), {tool: name}), LOGOUT[tool])
    shutil.rmtree(folder(tool, name))


def overview() -> dict:
    """Each agent's accounts with their state and which one is in use, for Settings."""
    from . import chat

    out = {}
    for tool in TOOLS:
        out[tool] = []
        for name in names(tool):
            signed_in, who = status(tool, name)
            limit = chat.limit_of(tool, name)
            state = "signed out" if not signed_in else "limited" if limit else "ready"
            out[tool].append({"name": name, "who": who, "state": state,
                              "resets": limit["resets"] if limit else 0, "current": name == current(tool)})
    return out
