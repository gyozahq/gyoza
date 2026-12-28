"""Locks a run started by a cloud agent's message to its own folder, with the operating system's sandbox:
sandbox-exec on macOS, bubblewrap on Linux. The run reads its folder, the tool's install and config,
and system files; it writes only temp and the tool's own state. Nothing else in home, not even its folder."""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path

from . import accounts, vault

CONFIG = {"claude": (".claude", ".claude.json"), "codex": (".codex",)}
# Settings, hooks and instructions inside the tool's folder stay read only, so a run cannot change later runs.
FIXED = {"claude": ("settings.local.json", "keybindings.json"), "codex": ("hooks.json", ".hook-trust", "config.toml.bak-gyoza")}
NO_MAC = "Not run: sandbox-exec is missing on this Mac, and a cloud agent's message runs only inside it."
# The only variables a locked run gets, besides Claude's token: the basics, the account folders
# accounts.use sets, the message-run marker, and proxy and certificate settings to reach the model.
KEEP = {"PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TMPDIR", "TEAM_MESSAGE_RUN",
        *(v for var in accounts.FOLDER_VAR.values() for v in (var, f"MAIN_{var}")),
        "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "no_proxy", "all_proxy",
        "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"}
NO_TOKEN = ("To let cloud agents message Claude, run claude setup-token and save the token in "
            "Settings → Vault as CLAUDE_CODE_OAUTH_TOKEN.")
NO_LINUX = "Not run: a cloud agent's message runs only inside bubblewrap. Install bubblewrap (bwrap) and send it again."


def _install(path: Path, home: Path) -> list[Path]:
    """What a tool installed under home needs to start: the command, and its version or package folder."""
    real = path.resolve()
    if home not in real.parents:
        return [path] if home in path.parents else []
    parts = real.relative_to(home).parts
    if "node_modules" in parts:  # npm, nvm, bun: the prefix that holds bin/node and lib/node_modules
        at = parts.index("node_modules")
        keep = parts[:at - 1] if at and parts[at - 1] == "lib" else parts[:at]
    elif parts[:2] == (".local", "share"):
        keep = parts[:3]
    else:
        keep = parts[:-1]
    return [path, home.joinpath(*keep)]


def reads(tool: str, cmd0: str, env: dict) -> list[Path]:
    """The paths in home the run may read besides its folder: the tool, node, and the tool's config."""
    home = Path(env.get("HOME") or Path.home())
    out = [home / c for c in CONFIG.get(tool, ())]
    out += [Path(env[v]) for v in ("CLAUDE_CONFIG_DIR", "CODEX_HOME") if env.get(v)]
    for name in (cmd0, "node", "bun"):
        if found := shutil.which(name, path=env.get("PATH")):
            out += _install(Path(found), home)
    return out


def _roots(tool: str, env: dict) -> list[Path]:
    """The tool's main config folder and the account folder in use."""
    home = Path(env.get("HOME") or Path.home())
    roots = [home / CONFIG[tool][0]] if tool in CONFIG else []
    return roots + [Path(env[v]) for v in ("CLAUDE_CONFIG_DIR", "CODEX_HOME") if env.get(v)]


def fixed(tool: str, env: dict) -> list[Path]:
    """What the run may read but not change in the tool's folders: settings, hooks, instructions, and
    Claude's own file of connectors."""
    home = Path(env.get("HOME") or Path.home())
    names = (*accounts.SHARED.get(tool, ()), *FIXED.get(tool, ()))
    return [r / n for r in _roots(tool, env) for n in names] + [home / c for c in CONFIG.get(tool, ())[1:]]


def _q(p) -> str:
    return '"' + str(p).replace("\\", "\\\\").replace('"', '\\"') + '"'


def profile(folder: str, read: list[Path], write: list[Path], keep: list[Path], home: Path) -> str:
    """A sandbox-exec profile. Later rules win: home is shut, then the run's own paths are opened again."""
    temp = {os.path.realpath(tempfile.gettempdir()), "/private/tmp", "/private/var/tmp"}
    real = lambda ps: sorted({os.path.realpath(p) for p in ps} | {str(p) for p in ps})
    homes = real([home])
    lines = ["(version 1)", "(allow default)",
             "(deny file-write*)",
             "(allow file-write* " + " ".join(f"(subpath {_q(t)})" for t in sorted(temp)) + ' (subpath "/dev"))',
             "(deny file-read* file-write* " + " ".join(f"(subpath {_q(h)})" for h in homes) + ")",
             "(allow file-read-metadata)"]
    if read:
        lines.append("(allow file-read* " + " ".join(f"(subpath {_q(p)})" for p in real(read)) + ")")
    if write:
        lines.append("(allow file-read* file-write* " + " ".join(f"(subpath {_q(p)})" for p in real(write)) + ")")
    if keep:
        lines.append("(deny file-write* " + " ".join(f"(subpath {_q(p)})" for p in real(keep)) + ")")
    lines.append("(allow file-read* " + " ".join(f"(subpath {_q(p)})" for p in real([folder])) + ")")
    lines.append("(deny file-write* " + " ".join(f"(subpath {_q(p)})" for p in real([folder])) + ")")
    return "\n".join(lines) + "\n"


def _bwrap(box: str, cmd: list[str], folder: str, read: list[Path], write: list[Path], keep: list[Path], home: Path) -> list[str]:
    """The same lock with bubblewrap: the whole disk read only, an empty home, the run's paths put back."""
    args = [box, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
            "--tmpfs", str(home), "--die-with-parent"]
    for p in read:
        if p.exists():
            args += ["--ro-bind", str(p), str(p)]
    for p in write:
        if p.exists():
            args += ["--bind", str(p), str(p)]
    for p in keep:
        if p.exists():
            args += ["--ro-bind", str(p), str(p)]
    return [*args, "--ro-bind", folder, folder, "--chdir", folder, "--", *cmd]


def prepare(tool: str, cmd: list[str], env: dict) -> tuple[list[str] | str, dict]:
    """What changes for a locked run. Its environment is only KEEP, never Gyoza's own. Claude signs in with the vault's long-lived token, as the keychain
    is shut. Codex drops its own sandbox, which cannot start inside this one; the folder is read only here."""
    env = {k: v for k, v in env.items() if k in KEEP or k.startswith("LC_")}
    if tool == "claude":
        if not (token := vault.get("CLAUDE_CODE_OAUTH_TOKEN")):
            return NO_TOKEN, env
        env["CLAUDE_CODE_OAUTH_TOKEN"] = token
    if tool == "codex" and "-s" in cmd:
        cmd = [*cmd]
        cmd[cmd.index("-s") + 1] = "danger-full-access"
    return cmd, env


def wrap(tool: str, cmd: list[str], folder: str, env: dict) -> list[str] | str:
    """The command inside the sandbox, or the sentence that says why it was not run."""
    home = Path(env.get("HOME") or Path.home())
    read, write, keep = reads(tool, cmd[0], env), _roots(tool, env), fixed(tool, env)
    if sys.platform == "darwin":
        if not (box := shutil.which("sandbox-exec")):
            return NO_MAC
        return [box, "-p", profile(folder, read, write, keep, home), *cmd]
    if not (box := shutil.which("bwrap")):
        return NO_LINUX
    return _bwrap(box, cmd, folder, read, write, keep, home)
