"""`gyoza`: persistent agents and the app's views. Every other command is the knowledge factory's
(`gyoza run`, `gyoza watch`, `gyoza sync claude`, ...), so one command covers the whole setup.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path


def _refresh(folder: Path, plan: str) -> str:
    """Give an agent's workspace the person's latest knowledge before it works."""
    from knowledge_factory.config import load_org
    from knowledge_factory.hub import Store
    from knowledge_factory.people import pull_here
    from knowledge_factory.traces import pseudonym

    who = os.environ.get("KF_PERSON")
    if who:
        org = load_org()
        return pull_here(org, Store(org.hub_prefix), pseudonym(who), plan, folder)
    return ""


def _lead_chat(a) -> int:
    """One message in a project's ongoing chat with its lead. The chat is kept on the lead."""
    import io

    from . import agents, chat

    if a.tool == "grok":
        raise SystemExit("A project's chat needs Claude Code or Codex.")
    project = os.path.abspath(os.path.expanduser(a.folder))
    name = agents.lead_of(project, a.tool)

    class Keep(io.TextIOBase):
        def write(self, s: str) -> int:
            sys.stdout.write(s)
            for line in s.splitlines():
                e = json.loads(line) if line.startswith("{") else {}
                if e.get("t") == "done" and e.get("chat"):
                    agents.update(name, chat=e["chat"])
                elif e.get("t") == "session" and e.get("id"):
                    agents.update(name, session=e["id"], tool=a.tool)
            return len(s)

        def flush(self) -> None:
            sys.stdout.flush()

    return chat.send(a.tool, str(agents.root() / name / "workspace"), a.text, a.resume, out=Keep(), model=a.model,
                     attach=a.attach, ticket=False, asked=True, project=project, interactive=a.live)


def _agent_exists(agents, name: str) -> bool:
    return bool(name) and "/" not in name and "\\" not in name and name not in (".", "..") \
        and (agents.root() / name / "agent.json").is_file()


def agent(argv: list[str]) -> int:
    from . import agents

    p = argparse.ArgumentParser(prog="gyoza agent", description="persistent agents: make one, or run the ones that are due")
    p.add_argument("action", choices=["new", "turn", "say", "model", "pause", "resume", "set"])
    p.add_argument("name", nargs="?", default=None)
    p.add_argument("text", nargs="?", default="", help="for say: the message; for model: the model")
    p.add_argument("--scheduled", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--dispatch", action="store_true", help="start due turns without waiting for them")
    p.add_argument("--goal", default="")
    p.add_argument("--every", type=int, default=None, help="minutes between turns")
    p.add_argument("--plan", default="claude-code", choices=["claude-code", "codex"])
    p.add_argument("--template", default="", help="a template folder with instructions.md and skills/")
    p.add_argument("--project", default="", help="attach this agent to a project (one is its lead)")
    p.add_argument("--runs", type=int, help="a lead's ticket runs at once (default 2)")
    p.add_argument("--wip", type=int, help="a lead's tickets started and not merged at once (0, the default, for no cap)")
    p.add_argument("--light", choices=["on", "off"], help="a lead reviews low-risk tickets with tests only, no real flow (default off)")
    p.add_argument("--connectors", help="the connectors it may use, as a JSON list of names (default none)")
    p.add_argument("--push", choices=["on", "off"], help="let a lead push after it merges (default off)")
    p.add_argument("--model", default="", help="the model its lead and workers use (Claude: sonnet unless set)")
    p.add_argument("--on", action="append", default=[], help="start on events: ci, webhook, daily (repeatable or comma-separated)")
    p.add_argument("--off", action="append", default=[], help="stop starting on events: ci, webhook, daily, or all")
    p.add_argument("--at", default="", help="time of day for daily events, as HH:MM")
    p.add_argument("--action", dest="trigger_action", choices=["turn", "ticket"], default="", help="what a trigger does: start a turn, or file a ticket")
    a = p.parse_args(argv)
    if a.action in ("new", "set", "pause", "resume", "model", "say") or (a.action == "turn" and a.name):
        if not a.name:
            p.error(f"{a.action} needs an agent name")
    if a.name and a.action != "new" and not _agent_exists(agents, a.name):
        raise SystemExit(f"No agent called {a.name}.")
    connectors = None
    if a.connectors:
        try:
            connectors = json.loads(a.connectors)
        except ValueError:
            p.error("--connectors needs a JSON list of names")
        if not isinstance(connectors, list) or not all(isinstance(name, str) and name.strip() for name in connectors):
            p.error("--connectors needs a JSON list of names")
    if a.action in ("pause", "resume"):
        agents.update(a.name, paused=a.action == "pause")
        print(f"{a.name}: {a.action}d")
        return 0
    if a.action == "model":
        agents.set_model(a.name, a.text)
        return 0
    if a.action in ("new", "set"):
        folder = agents.root() / a.name
        existed = folder.is_dir()
        previous = (folder / "agent.json").read_text() if folder.parent == agents.root() and (folder / "agent.json").is_file() else None
        made, hook = None, ""
        if a.action == "new":
            goal = a.goal or (agents.LEAD_GOAL if a.project else "")
            try:
                made = agents.new(a.name, goal, a.every if a.every is not None else 60, a.plan, a.template, a.model, a.project)
            except ValueError as e:
                raise SystemExit(str(e)) from e
        settings = {**({"runs": max(1, a.runs)} if a.runs else {}), **({"wip": max(0, a.wip)} if a.wip is not None else {}),
                    **({"light": a.light == "on"} if a.light else {}), **({"push": a.push == "on"} if a.push else {}),
                    **({"connectors": connectors} if connectors is not None else {})}
        try:
            if settings:
                agents.update(a.name, **settings)
            if a.action == "set" and a.every is not None:
                agents.set_every(a.name, a.every)
            on, off = ",".join(a.on), ",".join(a.off)
            if on or off or a.at or a.trigger_action:
                agents.configure(a.name, on=on, off=off, at=a.at, action=a.trigger_action)
                if "webhook" in [k.strip().lower() for k in on.split(",")]:
                    hook = agents.hook_url(agents.load(a.name))
        except (ValueError, OSError) as e:
            if a.action == "new":
                if not existed:
                    import shutil
                    shutil.rmtree(folder, ignore_errors=True)
                elif previous is not None:
                    (folder / "agent.json").write_text(previous)
                else:
                    (folder / "agent.json").unlink(missing_ok=True)
            raise SystemExit(str(e)) from e
        if made is not None:
            print(f"made {made}")
        if hook:
            print(hook)
        return 0
    if a.action == "say":
        out = agents.say(a.name, a.text, refresh=_refresh)
        print(f"{a.name}: {out['note']} ({len(out['tasks'])} tasks: {', '.join(out['tasks']) or 'none'})")
        return 1 if out.get("failed") else 0
    if a.name:
        out = agents.turn(a.name, refresh=_refresh, scheduled=a.scheduled)
        print(f"{a.name}: {out['note']} ({len(out['tasks'])} tasks: {', '.join(out['tasks']) or 'none'})")
        return 0

    import subprocess
    from contextlib import nullcontext

    from . import devices, host, later, mainchat, push, space

    with host.minute_lock() if a.dispatch else nullcontext(True) as held:
        if not held:
            return 0
        devices.keep()
        try:
            push.notify_new()
        except Exception:  # a notice must never stop the due agents
            pass
        try:
            later.due()
        except Exception:  # a held message must never stop the due agents
            pass
        space.due()

        if any(w["next"] <= time.time() for w in mainchat.wakes()):
            subprocess.Popen([sys.executable, "-m", "gyoza.cli", "wake"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
        agents.poll_triggers()
        names = agents.due()
        if not names:
            print("No agent is due.")
            return 0
        # A scheduled child must not keep the app's output pipes open.
        stream = subprocess.DEVNULL if a.dispatch else None
        children = [subprocess.Popen([sys.executable, "-m", "gyoza.cli", "agent", "turn", name, "--scheduled"],
                                     stdin=subprocess.DEVNULL, stdout=stream, stderr=stream, start_new_session=a.dispatch)
                    for name in names]
        if a.dispatch:
            return 0
        codes = [child.wait() for child in children]
        return int(any(codes))


def setup_link() -> None:
    """One known place for this install, so the app finds it."""
    link = Path.home() / ".gyoza" / "gyoza"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.unlink(missing_ok=True)
    link.symlink_to(Path(sys.executable).with_name("gyoza"))


def daytime(dry: bool) -> str:
    """Schedule learning and due turns independently, even with the app closed."""
    import subprocess
    from shlex import quote

    exe = quote(str(Path(sys.executable).with_name("gyoza")))
    out = Path.home() / ".gyoza" / "daytime.log"
    path = os.environ.get("PATH", "")
    if sys.platform == "darwin":
        import plistlib

        folder = Path.home() / "Library" / "LaunchAgents"
        for label, interval, args in [("dev.gyoza.daytime", 900, ["watch"]),
                                      ("dev.gyoza.agents", 60, ["agent", "turn", "--dispatch"])]:
            plist = folder / f"{label}.plist"
            body = {"Label": label, "ProgramArguments": [str(Path(sys.executable).with_name("gyoza")), *args],
                    "StartInterval": interval, "RunAtLoad": args[0] == "agent",
                    "StandardOutPath": str(out), "StandardErrorPath": str(out), "EnvironmentVariables": {"PATH": path}}
            if not dry:
                out.parent.mkdir(parents=True, exist_ok=True)
                folder.mkdir(parents=True, exist_ok=True)
                plist.write_bytes(plistlib.dumps(body))
                subprocess.run(["launchctl", "unload", str(plist)], capture_output=True, check=False)
                subprocess.run(["launchctl", "load", str(plist)], capture_output=True, check=False)
        return f"{'would write' if dry else 'wrote'} jobs in {folder} (watch every 15 minutes, agent check every minute)"
    line = (f"*/15 * * * * PATH={quote(path)} {exe} watch >> {out} 2>&1 # gyoza daytime\n"
            f"* * * * * PATH={quote(path)} {exe} agent turn >> {out} 2>&1")
    if not dry:
        try:
            cur = subprocess.run(["crontab", "-l"], capture_output=True, text=True, check=False).stdout
            keep = "".join(ln + "\n" for ln in cur.splitlines() if "agent turn" not in ln and "# gyoza daytime" not in ln)
            done = subprocess.run(["crontab", "-"], input=keep + line + "\n", text=True, check=False)
        except OSError:
            return "cron is not installed here. Use `gyoza host --systemd` to keep Gyoza running."
        if done.returncode:
            return "could not write the cron jobs. Use `gyoza host --systemd` to keep Gyoza running."
    return f"cron: {line}"


EDITORS = {"vscode": "VS Code", "cursor": "Cursor", "zed": "Zed", "xcode": "Xcode", "default": "System default"}
EDITOR_FILE = Path.home() / ".gyoza" / "editor"


def editor_choice() -> str:
    """The editor picked in Settings, or the system default."""
    try:
        choice = EDITOR_FILE.read_text().strip()
    except OSError:
        choice = ""
    return choice if choice in EDITORS else "default"


def set_editor(choice: str) -> str:
    """Saves the editor picked in Settings."""
    if choice not in EDITORS:
        raise SystemExit("Editor is one of: " + ", ".join(EDITORS) + ".")
    EDITOR_FILE.parent.mkdir(parents=True, exist_ok=True)
    EDITOR_FILE.write_text(choice)
    return choice


def _open_command(choice: str, target: Path, line: str | None) -> list[str]:
    """The command that opens a file or folder in the chosen editor."""
    import shlex
    import shutil

    configured = os.environ.get("GYOZA_EDITOR")
    if configured:
        cmd = shlex.split(configured)
        if not cmd:
            raise SystemExit("No editor found. Set GYOZA_EDITOR.")
        if line and Path(cmd[0]).name in ("cursor", "code"):
            cmd += ["-g", f"{target}:{line}"]
        elif line and Path(cmd[0]).name not in ("open", "xdg-open"):
            cmd.append(f"+{line}")
        return [*cmd, str(target)]
    if choice == "default":
        opener = shutil.which("open") if sys.platform == "darwin" else (shutil.which("xdg-open") or "")
        if not opener:
            raise SystemExit("No editor found. Set GYOZA_EDITOR.")
        return [opener, str(target)]
    cli, app, label = {
        "vscode": ("code", "Visual Studio Code", "VS Code"),
        "cursor": ("cursor", "Cursor", "Cursor"),
        "zed": ("zed", "Zed", "Zed"),
        "xcode": ("xed", "Xcode", "Xcode"),
    }[choice]
    if choice == "xcode" and target.is_dir():
        opener = shutil.which("open") if sys.platform == "darwin" else ""
        if opener:
            return [opener, "-a", app, str(target)]
    if exe := shutil.which(cli):
        if line:
            if choice in ("vscode", "cursor"):
                return [exe, "-g", f"{target}:{line}"]
            if choice == "zed":
                return [exe, f"{target}:{line}"]
            if choice == "xcode":
                return [exe, "--line", str(line), str(target)]
        return [exe, str(target)]
    opener = shutil.which("open") if sys.platform == "darwin" else ""
    if opener:
        return [opener, "-a", app, str(target)]
    raise SystemExit(f"{label} is not installed. Choose another editor in Settings, or set GYOZA_EDITOR.")


def open_file(folder: str, path: str | None = None, line: str | None = None) -> int:
    """Opens a file at a line, or the folder itself, in the editor from Settings."""
    import subprocess

    root = Path(folder).expanduser().resolve()
    if not root.is_dir():
        raise SystemExit("file is outside the folder" if path else f"no such folder: {folder}")
    target = root
    if path:
        target = (root / path).resolve()
        if not target.is_relative_to(root):
            raise SystemExit("file is outside the folder")
        if not target.is_file():
            raise SystemExit(f"no such file: {path}")
    if line is not None and (not path or not (line.isascii() and line.isdecimal() and int(line) > 0)):
        raise SystemExit("line must be a positive integer")
    cmd = _open_command(editor_choice(), target, line)
    try:
        return subprocess.run(cmd).returncode
    except OSError as e:
        raise SystemExit(str(e)) from e


def check_project(where: str) -> dict:
    """Checks a folder path or GitHub link before adding it, so the browser can say what is wrong."""
    import re

    where = where.strip()
    if not where:
        return {"ok": False, "error": "Enter a folder path or a GitHub link."}
    if re.match(r"^(https?://|git@)", where):
        return {"ok": True, "path": ""}
    if not (where.startswith(("/", "~", "./", "../")) or re.match(r"^[A-Za-z]:[\\/]", where)):
        return {"ok": False, "error": "Use a full folder path on this computer (starting with / or ~), or a GitHub link."}
    folder = Path(where).expanduser().resolve()
    if not folder.is_dir():
        return {"ok": False, "error": f"No folder at {folder}. Check the path."}
    return {"ok": True, "path": str(folder)}


def add_project(where: str) -> Path:
    """A folder to chat in: an existing folder, or a git repo copied into ~/Projects (or home) the first time."""
    import re
    import subprocess

    from .local import remember_project

    if re.match(r"^(https?://|git@)", where):
        name = re.sub(r"\.git$", "", where.rstrip("/").split("/")[-1].split(":")[-1])
        base = Path.home() / "Projects"
        folder = (base if base.is_dir() else Path.home()) / name
        if not folder.exists():
            done = subprocess.run(["git", "clone", where, str(folder)], capture_output=True, text=True)
            if done.returncode:
                raise SystemExit((done.stderr.strip().splitlines() or ["git clone failed"])[-1])
    else:
        folder = Path(where).expanduser()
    folder = folder.resolve()
    if not folder.is_dir():
        raise SystemExit(f"no such folder: {folder}")
    remember_project(folder)
    return folder


# The knowledge factory archive is the one pyproject.toml pins; change both together.
REPOS = ["git+https://github.com/gyozahq/gyoza",
         "https://github.com/gyozahq/knowledge-factory/archive/d6e6c90ea14fb6794c668b15d5ef2ad17a545b6c.tar.gz"]


def update_steps() -> list[tuple[list[str], str | None]]:
    """The commands that upgrade gyoza and the knowledge factory where this copy is installed:
    a uv tool, a cloned repo, or any other environment. Knowledge and settings live elsewhere and are not touched."""
    import shutil
    import subprocess
    from importlib.metadata import distribution

    if (Path(sys.prefix) / "app-engine").exists():
        return []  # it came inside the app, which updates it
    uv = shutil.which("uv")
    info = json.loads(distribution("gyoza").read_text("direct_url.json") or "{}")
    if info.get("dir_info", {}).get("editable"):
        repo = Path(info["url"].removeprefix("file://"))
        steps: list[tuple[list[str], str | None]] = [(["git", "pull", "--ff-only"], str(repo))]
        if uv and (repo / "uv.lock").exists():
            return steps + [([uv, "sync"], str(repo))]
        return steps + [([sys.executable, "-m", "pip", "install", "--upgrade", "-e", str(repo), REPOS[1]], None)]
    if uv:
        tools = subprocess.run([uv, "tool", "dir"], capture_output=True, text=True).stdout.strip()
        if tools and Path(sys.prefix).resolve().parent == Path(tools).resolve():
            return [([uv, "tool", "install", "--force", "--reinstall", "--refresh", REPOS[0]], None)]
        return [([uv, "pip", "install", "--python", sys.executable, "--upgrade", "--refresh", *REPOS], None)]
    return [([sys.executable, "-m", "pip", "install", "--upgrade", *REPOS], None)]


def update(dry: bool) -> int:
    import subprocess
    from shlex import join

    steps = update_steps()
    if not steps:
        print("The engine comes with the app. Update the app to update both.")
        return 0
    for cmd, cwd in steps:
        print(f"{'would run' if dry else 'running'}: {join(cmd)}" + (f"  (in {cwd})" if cwd else ""), flush=True)
        if not dry and subprocess.run(cmd, cwd=cwd).returncode:
            print(f"failed: {join(cmd)}", file=sys.stderr)
            return 1
    print("Nothing changed (dry run)." if dry else "Gyoza is up to date.")
    return 0


def transfer(argv: list[str]) -> int:
    """`gyoza export` writes every level as a plain folder; `gyoza import` brings one back."""
    import subprocess

    from . import knowledge

    p = argparse.ArgumentParser(prog=f"gyoza {argv[0]}")
    if argv[0] == "export":
        p.add_argument("--out", default=None, help="the folder to write (default ~/Gyoza-export-<date>)")
        p.add_argument("--reveal", default=None, help="open an export folder in the file manager")
        a = p.parse_args(argv[1:])
        if a.reveal:
            folder = Path(a.reveal).expanduser()
            if not (folder / "README.md").is_file() or "Gyoza export" not in (folder / "README.md").read_text():
                raise SystemExit(f"not a Gyoza export: {folder}")
            subprocess.run(["open" if sys.platform == "darwin" else "xdg-open", str(folder)], check=False)
            return 0
        print(json.dumps({"path": str(knowledge.export(Path(a.out) if a.out else None))}))
        return 0
    p.add_argument("folder")
    p.add_argument("--dry-run", action="store_true", help="print what would change, change nothing")
    a = p.parse_args(argv[1:])
    lines = knowledge.import_(Path(a.folder), a.dry_run)
    print(("Dry run, nothing changed. Would import:\n" if a.dry_run else "Imported, as new and untested:\n") + "\n".join(lines))
    return 0


def _merged(result: dict, copy: str) -> dict:
    from . import tickets

    if result["merged"] and (note := tickets.merged(str(Path(copy).expanduser()))):
        result["note"] = note
    return result


def _apply_env() -> None:
    """Settings from kf.toml's [env] table, unless already set. Same as the factory, without importing it."""
    import tomllib

    home = Path.home() / ".knowledge-factory"
    path = Path(os.environ.get("KF_CONFIG") or next(
        (p for p in (Path("kf.toml"), home / "kf.toml") if p.exists()), "kf.toml")).expanduser()
    if path.exists():
        for k, v in tomllib.loads(path.read_text()).get("env", {}).items():
            os.environ.setdefault(k, str(v))


HELP = """usage: gyoza COMMAND

Use your coding agents by project, from your own computer.

Start
  web                    open Gyoza in your browser
  host                   keep Gyoza running on an always-on computer
  devices on|off|code    use Gyoza from your phone or another computer
  account link URL       show this computer on your other signed-in devices
  open FOLDER [PATH]     open a folder or file in your editor
  open-url URL           open a web link in your browser
  editor NAME            pick the editor: vscode, cursor, zed, xcode or default

Work
  project add FOLDER     add a project (a folder or a git link)
  chat TOOL FOLDER TEXT  send a message (TOOL: claude, codex or grok)
  search TEXT            search inside your chats
  scripts FOLDER         list a project's scripts
  exec FOLDER COMMAND    run a command in a project
  look URL PICTURE       save a picture of a local page
  tickets list FOLDER    a project's tickets (add, set, run, begin, end)
  prs show FOLDER N      read a pull request (review, merge)
  view files FOLDER      project files (view chat, pulls, changes, ...)
  view usage [RANGE]     token use for a time range
  vault list             names of the secrets your agents get (set, remove)

Agents and team
  agent new NAME --goal TEXT  make a persistent agent (set, pause, resume, turn, say, model)
  team                   members; team send NAME TEXT, messages, read, add, link, check, remove, wake, history, serve, mcp
  workspace connect REPO  connect a team repo; also sync, leave, rename NAME, me NAME, messages on|off
  share chat ID org|team:NAME|off [TITLE]
  teams PERSON [TEAM...]
  templates install|share|unshare  (view templates lists them)
  connectors add|remove|on|off|login
  accounts add|use|remove
  connect TOOL install|login|key

Git
  git save FOLDER PATH   write a file from stdin (copy, branches, setup, undo, commit, credit, pr, merge, update, checkpoint, rewind)
  thread ID key=value

Learning
  setup --local          turn learning on, kept on this computer
  status                 what has been learned
  learning on|off        turn learning on or stop it
  teach remember|wrong|share
  approve test|live SCOPE
  export [--out DIR]     export what was learned (import DIR)

Everyday
  start seen|skipped     mark onboarding steps
  later list|add|cancel  messages and tickets held for a plan reset
  budget ticket|agent    spend ceilings
  wake                   run due saved wakes
  ask-tools, look-tools  helper MCP servers on stdio
  update                 update Gyoza

All commands: https://github.com/gyozahq/gyoza/blob/main/docs/commands.mdx"""


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if not argv or argv[0] in ("-h", "--help"):
        print(HELP)
        return 0
    if os.environ.pop("GYOZA_LEARNING_OFF", None):  # a parent call kept learning local; decide again from kf.toml
        os.environ.pop("KF_STORE", None)
    _apply_env()  # the person's settings from kf.toml, as for every kf command
    if not os.environ.get("KF_PERSON") and argv[:1] not in (["setup"], ["learning"]):
        # Learning is off: knowledge, memory and metrics are read only from this computer, never from LangSmith.
        os.environ.update(KF_STORE="local", GYOZA_LEARNING_OFF="1")
    from . import accounts

    accounts.apply()  # agents this command starts sign in as the account in use
    if argv[:1] == ["open-url"] and len(argv) == 2:
        import webbrowser
        from urllib.parse import urlsplit

        url = urlsplit(argv[1])
        if url.scheme not in ("http", "https") or not url.hostname or not webbrowser.open(argv[1]):
            raise SystemExit("Could not open that web link.")
        return 0
    if argv[:1] == ["ci"]:
        from . import ci
        return ci.main(argv[1:])
    if argv[:1] == ["open"]:
        if len(argv) not in (2, 3, 4):
            raise SystemExit("usage: gyoza open <folder> [path] [line]")
        return open_file(*argv[1:])
    if argv[:2] == ["view", "editor"]:
        print(json.dumps({"editor": editor_choice()}))
        return 0
    if argv[:1] == ["editor"] and len(argv) == 2:
        print(json.dumps({"editor": set_editor(argv[1])}))
        return 0
    if argv[:1] == ["web"]:
        from . import web

        w = argparse.ArgumentParser(prog="gyoza web", description="open the app's screens in your browser")
        w.add_argument("--port", type=int, default=8790)
        w.add_argument("--no-open", action="store_true", help="print the address without opening a browser")
        a = w.parse_args(argv[1:])
        return web.serve(a.port, not a.no_open)
    if argv[:1] == ["host"]:
        from . import host

        h = argparse.ArgumentParser(prog="gyoza host", description="run Gyoza headless on this computer")
        h.add_argument("--systemd", action="store_true", help="print a user systemd unit and exit")
        a = h.parse_args(argv[1:])
        if a.systemd:
            print(host.unit())
            return 0
        return host.run()
    if argv[:1] == ["update"]:
        return update("--dry-run" in argv)
    if argv[:1] == ["agent"]:
        return agent(argv[1:])
    if argv[:2] == ["view", "agents"]:
        from . import agents

        print(json.dumps(agents.overview(), default=str))
        return 0
    if argv[:2] == ["view", "review"] and len(argv) == 5:
        from . import chat

        print(json.dumps(chat.review(*argv[2:])))
        return 0
    if argv[:2] == ["view", "changes"] and len(argv) in (3, 4):
        from . import chat

        print(json.dumps(chat.changes(argv[2], commit=argv[3] if len(argv) == 4 else "")))
        return 0
    if argv[:1] == ["recurring"] or argv[:2] == ["view", "recurring"]:
        from . import recurring

        return recurring.main(argv)
    if argv[:2] == ["view", "file"] and len(argv) in (4, 5):
        from . import git

        print(json.dumps(git.file_text(argv[2], argv[3], argv[4] if len(argv) == 5 else "")))
        return 0
    if argv[:2] == ["view", "files"] and len(argv) == 3:
        from . import git

        print(json.dumps(git.listed(argv[2])))
        return 0
    if argv[:2] == ["view", "image"] and len(argv) == 3:
        from . import images

        try:
            print(json.dumps({"src": images.data_url(argv[2])}))
        except (ValueError, OSError) as e:
            print(f"Could not show the image: {e}", file=sys.stderr)
            return 1
        return 0
    if argv[:2] == ["view", "knowledge"]:
        from . import knowledge

        print(json.dumps(knowledge.levels(["claude-code", "codex"]), default=str))
        return 0
    if argv[:1] == ["team"]:
        from . import team

        sub = argv[1:2]
        if sub == ["serve"]:
            team.serve_http(int(argv[2]) if len(argv) > 2 else 8807)
        elif sub == ["mcp"]:
            team.serve_local()
        elif sub == ["run"] and len(argv) == 3:  # started by a message to a local agent
            team.work(argv[2])
        elif sub == ["add"] and len(argv) >= 3:
            print(team.add_cloud(argv[2], " ".join(argv[3:])))
        elif sub == ["send"] and len(argv) >= 4:
            sender, reply_to, thread, words, rest = "you", "", "", [], argv[3:]
            while rest:
                if rest[0] == "--from" and len(rest) >= 2:
                    sender, rest = rest[1], rest[2:]
                elif rest[0] == "--reply-to" and len(rest) >= 2:
                    reply_to, rest = rest[1], rest[2:]
                elif rest[0] == "--thread" and len(rest) >= 2:
                    thread, rest = rest[1], rest[2:]
                else:
                    words.append(rest[0])
                    rest = rest[1:]
            said = team.send(sender, argv[2], " ".join(words), reply_to=reply_to, thread=thread)
            print(said)
            if said.startswith(("Not sent:", "No one called")):
                return 1
        elif sub == ["wake"] and len(argv) == 3:  # the key comes on stdin, so it is never in a process list
            try:
                given = json.loads(sys.stdin.read() or "{}")
            except ValueError:
                given = None
            if not isinstance(given, dict):
                print('usage: gyoza team wake NAME < JSON with {"url": "https://...", "key": "..."}', file=sys.stderr)
                return 2
            team.set_wake(argv[2], given.get("url", ""), given.get("key", ""))
            print(json.dumps(team.members()))
        elif sub == ["link"] and len(argv) == 3:
            print(team.link(argv[2]))
        elif sub == ["check"] and len(argv) == 3:
            print(json.dumps(team.check(argv[2])))
        elif sub == ["remove"] and len(argv) == 3:
            if not team.remove_cloud(argv[2]):
                print(f"No cloud agent called {argv[2]}.", file=sys.stderr)
                return 1
            print(json.dumps(team.members()))
        elif sub == ["history"] and len(argv) == 4:
            team.set_history(argv[2], argv[3])
            print(json.dumps(team.members()))
        elif sub == ["messages"]:
            limit, thread, offset, member, root, rest = None, "", 0, "", "", argv[2:]
            while rest:
                if rest[:1] == ["--thread"] and len(rest) >= 2:
                    thread, rest = rest[1], rest[2:]
                elif rest[:1] == ["--with"] and len(rest) >= 2:
                    member, rest = rest[1], rest[2:]
                elif rest[:1] == ["--root"] and len(rest) >= 2:
                    root, rest = rest[1], rest[2:]
                elif rest[:1] == ["--limit"] and len(rest) >= 2 and rest[1].isdigit():
                    limit, rest = int(rest[1]), rest[2:]
                elif rest[:1] == ["--offset"] and len(rest) >= 2 and rest[1].isdigit():
                    offset, rest = int(rest[1]), rest[2:]
                else:
                    print("usage: gyoza team messages [--thread ID] [--with NAME] [--root ID] [--limit N] [--offset N]", file=sys.stderr)
                    return 2
            print(json.dumps(team.messages(limit=limit, thread=thread, offset=offset, member=member, conversation=root)))
        elif sub == ["read"]:  # the person's or a member's unread messages, marked read
            if len(argv) == 4 and argv[2] == "--member":
                print(json.dumps(team.inbox(argv[3])))
            elif len(argv) in (4, 6) and argv[2] == "--from" and (len(argv) == 4 or argv[4] == "--ids"):
                print(json.dumps(team.inbox("you", sender=argv[3], ids=set(argv[5].split(",")) if len(argv) == 6 else None)))
            elif len(argv) == 2:
                print(json.dumps(team.inbox("you")))
            else:
                print("usage: gyoza team read [--member NAME | --from SENDER [--ids A,B]]", file=sys.stderr)
                return 2
        elif not sub:
            print(json.dumps(team.members()))
        else:
            print("usage: gyoza team | team send NAME TEXT [--reply-to ID] [--from MEMBER] [--thread ID] |"
                  " messages [--thread ID] [--with NAME] [--root ID] [--limit N] [--offset N] | read [--member NAME | --from SENDER [--ids A,B]] | serve [PORT] | mcp |"
                  " run NAME | add NAME [ABOUT] | wake NAME < JSON | link NAME | check NAME | remove NAME | history NAME on|off", file=sys.stderr)
            return 2
        return 0
    if argv[:2] in (["view", "workspace"], ["view", "shared"]) or argv[:1] in (["workspace"], ["share"]):
        from . import workspace as ws

        if argv == ["view", "workspace"]:
            print(json.dumps(ws.view()))
        elif argv == ["view", "shared"]:
            from . import space

            rows = [{k: v for k, v in c.items() if k != "text"} for c in space.theirs()]
            print(json.dumps({"chats": [*ws.shared()["chats"], *rows]}))
        elif argv[:2] == ["share", "read"] and len(argv) == 3:
            from . import space

            print(json.dumps(next((c for c in space.theirs() if c["id"] == argv[2]), {})))
        elif argv[:2] == ["share", "chat"] and len(argv) >= 4:
            from . import space

            ws.share_chat(argv[2], argv[3], " ".join(argv[4:]))
            space.due(now=True)
            print(json.dumps(ws.shared()))
        elif argv[1:2] in (["rename"], ["me"]) and len(argv) >= 3:
            (ws.rename if argv[1] == "rename" else ws.set_me)(" ".join(argv[2:]))
            print(json.dumps(ws.view()))
        elif argv[1:2] == ["messages"] and len(argv) == 3 and argv[2] in ("on", "off"):
            from . import space

            print(json.dumps(space.set_messages(argv[2] == "on")))
        elif argv[1:2] == ["connect"] and len(argv) == 3 or argv[1:] in (["sync"], ["leave"]):
            from . import space

            print(json.dumps(space.connect(argv[2]) if argv[1] == "connect" else space.sync() if argv[1] == "sync" else space.leave()))
        else:
            print("usage: gyoza workspace connect <repo>|sync|leave|rename <name>|me <name>|messages on|off;"
                  " gyoza share chat <id> org|team:<name>|off [title]; gyoza view workspace|shared", file=sys.stderr)
            return 2
        return 0
    if argv[:2] == ["view", "connectors"]:
        from . import chat

        print(json.dumps(chat.connectors()))
        return 0
    if argv[:1] == ["connectors"] and len(argv) >= 2:
        from . import chat

        try:
            if argv[1] == "add" and len(argv) == 5:
                print(json.dumps(chat.manage_connectors("add", argv[2], argv[4], argv[3])))
            elif argv[1] in ("remove", "on", "off") and len(argv) == 4:
                print(json.dumps(chat.manage_connectors(argv[1], argv[2], argv[3])))
            elif argv[1] == "login" and len(argv) == 4:
                print(json.dumps(chat.login_connector(argv[2], argv[3])))
            else:
                print("usage: gyoza connectors add NAME TARGET claude|codex|both;"
                      " remove|on|off NAME claude|codex|both; login claude|codex NAME", file=sys.stderr)
                return 2
        except ValueError as e:
            print(str(e), file=sys.stderr)
            return 1
        return 0
    if argv[:2] == ["view", "loads"]:
        from . import chat

        print(json.dumps(chat.loads()))
        return 0
    if argv[:2] == ["view", "commands"] and len(argv) in (3, 4):
        from . import commands

        print(json.dumps(commands.listed(argv[2], argv[3] if len(argv) > 3 else "claude")))
        return 0
    if argv[:2] == ["view", "setup"] and len(argv) == 3:
        from . import setup

        print(json.dumps(setup.listed(argv[2])))
        return 0
    if argv[:2] == ["view", "pick-project"] and len(argv) == 3:
        from . import mainchat

        print(json.dumps({"path": mainchat.pick(argv[2])}))
        return 0
    if argv[:2] == ["view", "models"]:
        from . import chat

        print(json.dumps(chat.models()))
        return 0
    if argv[:2] == ["view", "providers"]:
        from . import providers

        print(json.dumps(providers.listed()))
        return 0
    if argv[:1] == ["provider"]:
        from . import providers

        if argv[1:2] == ["add"] and len(argv) >= 6:
            print(json.dumps(providers.add(argv[2], argv[3], argv[4], *argv[5:])))
            return 0
        if argv[1:2] == ["remove"] and len(argv) == 3:
            providers.remove(argv[2])
            print(json.dumps(providers.listed()))
            return 0
        print("usage: gyoza provider add NAME BASE_URL ENV_VAR MODEL [MODEL...]; gyoza provider remove NAME", file=sys.stderr)
        return 2
    if argv[:1] == ["vault"]:
        from . import vault

        names, project = argv[2:], ""
        if "--project" in names[:-1]:
            at = names.index("--project")
            project = names[at + 1]
            del names[at:at + 2]
        if argv[1:2] == ["list"] and len(names) <= 1:
            print(json.dumps({"keychain": vault.keychain(), "names": vault.names(names[0] if names else "")}))
            return 0
        if argv[1:2] == ["set"] and len(names) == 1:
            print(json.dumps(vault.set_(names[0], sys.stdin.read(), project)))
            if not vault.keychain():
                print(f"No Keychain on this computer, so the value is in {vault.FILE}, readable only by you.", file=sys.stderr)
            return 0
        if argv[1:2] == ["remove"] and len(names) == 1:
            print(json.dumps(vault.remove(names[0], project)))
            return 0
        print("usage: gyoza vault list [FOLDER]; gyoza vault set NAME [--project FOLDER] < value; "
              "gyoza vault remove NAME [--project FOLDER]", file=sys.stderr)
        return 2
    if argv[:2] == ["view", "limits"]:
        from . import chat

        print(json.dumps(chat.limits()))
        return 0
    if argv[:1] == ["later"] or argv[:2] == ["view", "later"]:
        from . import later

        sub, rest = ("list" if argv[0] == "view" else argv[1] if len(argv) > 1 else "list"), argv[2:]
        try:
            if sub == "add" and rest:
                kw = dict(x.split("=", 1) for x in rest if "=" in x and not x.startswith("attach="))
                attach = [x[7:] for x in rest if x.startswith("attach=")]
                out = later.add(rest[0], **kw, attach=attach)
            elif sub == "cancel" and len(rest) == 1:
                out = later.cancel(rest[0])
            elif sub == "list":
                out = later.items()
            else:
                print("gyoza later list | add chat tool=... folder=... text=... [resume= model= effort= access= attach=...] "
                      "| add ticket ticket=ID tool=... [access= model=] | cancel <id>", file=sys.stderr)
                return 2
        except (TypeError, ValueError) as e:
            print(json.dumps({"error": str(e)}))
            return 1
        print(json.dumps(out))
        return 0
    if argv[:1] == ["budget"] or argv[:2] == ["view", "budget"]:
        from . import budget, tickets

        rest = argv[2:] if argv[0] == "view" else argv[1:]
        kind, who = (rest + ["", ""])[:2]
        kw = dict(x.split("=", 1) for x in rest[2:] if "=" in x)
        try:
            if kind == "ticket" and who:
                out = (budget.set_ticket(who, kw.get("tokens", ""), kw.get("usd", "")) if argv[0] == "budget"
                       else (lambda t: {"budget": t.get("budget"), "spent": budget.ticket_spent(t)})(tickets._find(tickets._load(), who)))
            elif kind == "agent" and who:
                from . import agents

                if not _agent_exists(agents, who):
                    raise ValueError(f"No agent called {who}.")
                if argv[0] == "budget":
                    out = budget.set_agent(who, kw.get("tokens", ""), kw.get("usd", ""))
                else:
                    b = agents.load(who).get("budget")
                    out = {"budget": b, "spent": budget.agent_spent(who, (b or {}).get("from", 0))}
            else:
                print("gyoza budget ticket <id> | agent <name> [tokens=N] [usd=X]  (no values clears it)", file=sys.stderr)
                return 2
        except (ValueError, SystemExit, FileNotFoundError) as e:
            print(json.dumps({"error": str(e)}))
            return 1
        print(json.dumps(out))
        return 0
    if argv == ["view", "accounts"]:
        print(json.dumps(accounts.overview()))
        return 0
    if argv[:1] == ["accounts"]:
        if argv[1:2] == ["add"] and len(argv) == 4:
            print(json.dumps(accounts.add(argv[2], argv[3])))
        elif argv[1:2] == ["use"] and len(argv) == 4:
            accounts.switch(argv[2], argv[3])
            print(json.dumps(accounts.current(argv[2])))
        elif argv[1:2] == ["remove"] and len(argv) == 4:
            accounts.remove(argv[2], argv[3])
            print(json.dumps(accounts.names(argv[2])))
        else:
            print("gyoza accounts add|use|remove claude|codex <name>", file=sys.stderr)
            return 2
        return 0
    if argv[:2] == ["view", "people"]:
        from . import knowledge

        print(json.dumps(knowledge.people()))
        return 0
    if argv[:1] == ["teams"] and len(argv) >= 2:
        from . import space

        print(space.edit_teams(argv[1], [t for t in argv[2:] if t]))
        space.due(now=True)
        return 0
    if argv[:2] == ["view", "places"]:
        from . import knowledge

        print(json.dumps(knowledge.places()))
        return 0
    if argv[:2] == ["teach", "share"] and len(argv) == 4:
        from . import knowledge

        from . import space

        print(json.dumps({"text": knowledge.share(argv[2], argv[3])}))
        space.due(now=True)
        return 0
    if argv == ["view", "learning"] or (argv[:1] == ["learning"] and len(argv) == 2 and argv[1] in ("on", "off")):
        from . import knowledge

        if argv[0] == "view":
            print(json.dumps({"on": bool(os.environ.get("KF_PERSON")), "local": os.environ.get("KF_STORE") == "local"}))
        elif argv[1] == "on":  # the key comes on stdin, so it is never in a process list
            raw = sys.stdin.read().strip()
            try:
                options = json.loads(raw) if raw else {}
            except json.JSONDecodeError as e:
                raise SystemExit("learning on expects a JSON object on stdin (or nothing for the defaults).") from e
            if not isinstance(options, dict):
                raise SystemExit("learning on expects a JSON object on stdin (or nothing for the defaults).")
            print(json.dumps({"failed": knowledge.turn_on(**options)}))
        else:
            print(knowledge.turn_off())
        return 0
    if argv[:2] == ["view", "curator"]:
        from . import knowledge

        print(json.dumps(knowledge.curator(), default=str))
        return 0
    if argv[:1] == ["account"]:
        from . import account

        rest = argv[1:]
        if rest[:1] == ["link"] and len(rest) >= 2:
            p = argparse.ArgumentParser(prog="gyoza account link", description="put this computer on your Gyoza account")
            p.add_argument("directory", help="the account service's https:// address")
            p.add_argument("--name", default="", help="how this computer is shown on your other devices")
            p.add_argument("--tunnel", default="", help="relay host:port, to be reached away from your network")
            p.add_argument("--pin", default="", help="the relay's key pin")
            a = p.parse_args(rest[1:])
            print(json.dumps(account.link(a.directory, a.name, a.tunnel, a.pin)))
        elif rest == ["poll"]:
            print(json.dumps(account.poll()))
        elif rest == ["unlink"]:
            print(json.dumps(account.unlink()))
        elif len(rest) == 3 and rest[0] == "allow":
            print(json.dumps(account.allow(rest[1], rest[2])))
        elif len(rest) == 2 and rest[0] in ("limit", "drop"):
            print(json.dumps(getattr(account, rest[0])(rest[1])))
        elif len(rest) == 2 and rest[0] == "resume":
            print(json.dumps(account.resume(None if rest[1] == "--clear" else rest[1])))
        elif rest:
            print("usage: gyoza account [link URL|poll|unlink|allow ID view|control|limit ID|drop ID|resume THREAD|--clear]", file=sys.stderr)
            return 2
        else:
            print(json.dumps(account.view()))
        return 0
    if argv[:1] == ["devices"]:
        from . import devices

        if argv[1:] == ["serve"]:
            devices.serve()
        elif argv[1:] in (["on"], ["off"]):
            print(json.dumps(devices.turn(argv[1] == "on")))
        elif argv[1:] == ["code"]:
            print(json.dumps(devices.code()))
        elif len(argv) >= 4 and argv[1] == "rename":
            print(json.dumps(devices.rename(argv[2], " ".join(argv[3:]))))
        elif len(argv) == 3 and argv[1] == "remove":
            print(json.dumps(devices.remove(argv[2])))
        elif argv[1:]:
            print("usage: gyoza devices [serve|on|off|code|rename NAME ...|remove ID]", file=sys.stderr)
            return 2
        else:
            print(json.dumps(devices.view()))
        return 0
    if argv[:1] == ["look"]:
        from . import look

        p = argparse.ArgumentParser(prog="gyoza look", description="open a local app's page in a hidden browser and save a picture")
        p.add_argument("url")
        p.add_argument("picture", help="where to save the PNG")
        p.add_argument("--script", default="", help="JavaScript to run on the page first; its value is printed")
        p.add_argument("--size", choices=list(look.SIZES), default="desktop")
        a = p.parse_args(argv[1:])
        print(json.dumps(look.look(a.url, a.picture, a.script, a.size)))
        return 0
    if argv[:2] == ["view", "templates"]:
        from . import templates

        print(json.dumps(templates.catalog(community=argv[2:] == ["--community"])))
        return 0
    if argv[:1] == ["templates"]:
        from . import agents, templates

        try:
            if len(argv) == 4 and argv[1] in ("install", "share"):
                apply = agents.install if argv[1] == "install" else templates.share
                result = apply(argv[2], json.loads(argv[3]))
            elif len(argv) == 3 and argv[1] == "unshare":
                templates.unshare(argv[2])
                result = {"ok": True}
            else:
                raise ValueError("Use templates install ID JSON, share ID JSON, or unshare ID.")
        except (ValueError, OSError) as e:
            raise SystemExit(str(e)) from e
        print(json.dumps(result))
        return 0
    if argv[:2] == ["view", "prompts"]:
        from . import live

        print(json.dumps(live.pending()))
        return 0
    if argv[:2] == ["view", "waiting"]:
        from . import knowledge

        print(json.dumps(knowledge.waiting()))
        return 0
    if argv[:1] == ["approve"] and len(argv) == 3 and argv[1] in ("test", "live"):
        from . import knowledge

        print(knowledge.approve(argv[2], argv[1] == "test"))
        return 0
    if argv[:1] in (["export"], ["import"]):
        return transfer(argv)
    if argv[:2] == ["view", "activity"]:
        from . import knowledge

        print(json.dumps(knowledge.activity(), default=str))
        return 0
    if argv[:2] == ["view", "usage"]:
        from . import usage

        rest = argv[2:]
        since = float(rest[0]) if len(rest) > 0 and rest[0] else 0.0
        until = float(rest[1]) if len(rest) > 1 and rest[1] else time.time() + 3600
        project = rest[2] if len(rest) > 2 else ""
        tool = rest[3] if len(rest) > 3 else ""
        print(json.dumps(usage.report(since, until, project, tool)))
        return 0
    if argv[:2] == ["view", "pulls"]:
        from . import pulls

        print(json.dumps(pulls.list_all("--all" in argv[2:]), default=str))
        return 0
    if argv[:2] in (["view", "projects"], ["view", "live"]):
        from . import local

        if argv[1] == "projects":
            result = local.projects(None) if "--all" in argv[2:] else local.projects()
        else:
            result = local.live()
        print(json.dumps(result, default=str))
        return 0
    if argv[:2] == ["view", "chat"]:
        from . import local

        if len(argv) not in (3, 4):
            print("usage: gyoza view chat ID [SINCE]", file=sys.stderr)
            return 2
        try:
            since = float(argv[3]) if len(argv) == 4 else 0
        except ValueError:
            print("usage: gyoza view chat ID [SINCE]", file=sys.stderr)
            return 2
        print(json.dumps(local.chat(argv[2], since), default=str))
        return 0
    if argv[:2] == ["view", "markdown"] and len(argv) == 3:
        from . import local

        try:
            print(json.dumps(local.markdown(argv[2]), default=str))
        except ValueError as e:
            raise SystemExit(str(e)) from e
        return 0
    if argv[:2] == ["view", "start"]:
        from . import start

        print(json.dumps(start.state()))
        return 0
    if argv[:1] == ["start"] and len(argv) == 2 and argv[1] in ("seen", "skipped"):
        from . import start

        print(json.dumps(start.mark(argv[1])))
        return 0
    if argv[:2] == ["view", "handover"] and len(argv) == 3:
        from . import local

        try:
            print(json.dumps(local.handover(argv[2])))
        except ValueError as e:
            raise SystemExit(str(e)) from e
        return 0
    if argv[:2] == ["view", "checkpoint"] and len(argv) == 3:
        from . import local

        try:
            kept = local.saved_checkpoint(argv[2])
            print(json.dumps({**(kept or local.checkpoint(argv[2])), "saved": bool(kept)}))
        except ValueError as e:
            raise SystemExit(str(e)) from e
        return 0
    if argv[:1] == ["move"]:
        from . import move

        return move.main(argv[1:])
    if argv[:1] == ["thread"]:
        from . import local

        if len(argv) < 3 or not all("=" in a for a in argv[2:]):
            print("usage: gyoza thread <id> title=<name> pinned=on archived=on project=<folder> handed_from=<id> handed_to=<id> (an empty value undoes it)", file=sys.stderr)
            return 2
        try:
            print(json.dumps(local.mark(argv[1], **dict(a.split("=", 1) for a in argv[2:]))))
        except ValueError as e:
            raise SystemExit(str(e)) from e
        return 0
    if argv[:1] == ["tickets"]:
        from . import tickets as tk

        sub, rest = (argv[1] if len(argv) > 1 else "list"), argv[2:]
        if sub in ("prompts", "reply") and len(rest) == 1:
            from . import live

            print(json.dumps(live.requests(rest[0], json.load(sys.stdin) if sub == "reply" else None)))
            return 0
        if sub == "run":
            p = argparse.ArgumentParser(prog="gyoza tickets run")
            p.add_argument("--background", action="store_true")
            p.add_argument("id"); p.add_argument("tool", choices=["claude", "codex", "grok"])
            p.add_argument("--access", default="edit", choices=["plan", "ask", "edit", "full"]); p.add_argument("--model", default="")
            p.add_argument("--say", default="", help="send a note to the agent")
            p.add_argument("--without", default="", help="start a Claude thread without: rules,connectors")
            a = p.parse_args(rest)
            if a.tool == "grok" and a.access == "ask":
                p.error("Ask first requires Claude Code or Codex")
            return tk.run(a.id, a.tool, a.access, a.model, say=a.say, without=a.without.split(","), background=a.background)
        if sub == "list" and "--short" in rest:  # one line per open ticket
            for t in tk.all_tickets(next((x for x in rest if x != "--short"), "")):
                if t["status"] != "done":
                    print(" | ".join(" ".join(str(t.get(k, "")).split()) for k in ("id", "status", "title", "note")).rstrip(" |"))
            return 0
        if sub == "go" and rest:
            from . import lead

            say = next((x[6:] for x in rest if x.startswith("--say=")), "")
            access = next((x[9:] for x in rest if x.startswith("--access=")), "")
            out = lead.go([x for x in rest if not x.startswith(("--say=", "--access="))], say, access=access)
            print(json.dumps(out))
            return 1 if any(line.endswith(": no such ticket") for line in out) else 0
        if sub in ("share", "sync", "people") and rest:
            from . import shared

            print(json.dumps(shared.share(rest[0], rest[1:] != ["off"]) if sub == "share"
                             else shared.sync(rest[0]) if sub == "sync" else shared.view(rest[0])))
            return 0
        do = {"list": lambda: tk.all_tickets(rest[0] if rest else ""),
              "add": lambda: tk.add(rest[0], rest[1], rest[2] if len(rest) > 2 else ""),
              "set": lambda: tk.update(rest[0], **dict(x.split("=", 1) for x in rest[1:])),
              "delete": lambda: tk.delete(rest[0]),
              "begin": lambda: tk.begin(rest[0]),
              "end": lambda: tk.end(rest[0], **dict(x.split("=", 1) for x in rest[1:]))}.get(sub)
        if not do:
            print("gyoza tickets list [folder] [--short] | add <folder> <title> [details] | set <id> key=value ... | delete <id> | share <folder> [off] | sync <folder> | people <folder> | begin <id> | end <id> key=value ... | go <id> ... [--say=<text>] | run <id> claude|codex|grok [--say <text>]", file=sys.stderr)
            return 2
        print(json.dumps(do()))
        return 0
    if argv[:1] == ["search"]:
        if len(argv) != 2:
            print("usage: gyoza search TEXT", file=sys.stderr)
            return 2
        from . import local

        print(json.dumps(local.search(argv[1])))
        return 0
    if argv[:1] == ["scripts"] and len(argv) == 2:
        from . import run

        try:
            print(json.dumps(run.scripts(argv[1])))
        except ValueError as e:
            raise SystemExit(str(e)) from e
        return 0
    if argv[:1] == ["exec"] and len(argv) == 3:
        from . import run
        from .git import copy_lock

        with copy_lock(argv[1]):
            return run.run(argv[1], argv[2], status=True)
    if argv[:1] == ["connect"]:
        from . import connect

        tool, step = (argv[1:3] + ["", ""])[:2]
        return connect.step(tool, step, remote="--remote" in argv[3:])
    if argv[:1] == ["teach"] and len(argv) >= 3 and argv[1] in ("remember", "wrong"):
        from . import knowledge

        msg = knowledge.remember(argv[2]) if argv[1] == "remember" else knowledge.wrong(argv[2], argv[3] if len(argv) > 3 else "")
        print(json.dumps({"text": msg}))
        return 0
    if argv == ["git", "copies"]:
        from . import git

        print(json.dumps(git.copies()))
        return 0
    if argv[:2] == ["git", "remove"]:
        from . import git

        if len(argv) != 3 and not (len(argv) == 5 and argv[3] == "--confirm"):
            raise SystemExit("usage: gyoza git remove FOLDER [--confirm CODE]")
        print(json.dumps(git.remove(argv[2], seen=argv[4] if len(argv) == 5 else "")))
        return 0
    if argv[:1] == ["prs"]:
        from . import pulls

        return pulls.command(argv[1:])
    if argv[:2] == ["git", "copy"] and len(argv) >= 3:
        from . import git

        rest, start = argv[2:], ""
        if "--from" in rest:
            i = rest.index("--from")
            if i + 1 >= len(rest):
                raise SystemExit("usage: gyoza git copy FOLDER [NAME] [--from BRANCH]")
            start, rest = rest[i + 1], rest[:i] + rest[i + 2:]
        if not rest or len(rest) > 2:
            raise SystemExit("usage: gyoza git copy FOLDER [NAME] [--from BRANCH]")
        print(json.dumps(git.isolate(rest[0], rest[1] if len(rest) > 1 else "", start)))
        return 0
    if argv[:2] == ["git", "setup"] and len(argv) >= 3:
        from . import git

        print(json.dumps(git.setup_command(argv[2], " ".join(argv[3:]) if len(argv) > 3 else None)))
        return 0
    if argv[:2] == ["git", "branches"] and len(argv) == 3:
        from . import git

        print(json.dumps(git.branches(argv[2])))
        return 0
    if argv[:2] == ["git", "save"] and len(argv) == 4:
        from . import git

        print(json.dumps(git.write_file(argv[2], argv[3], sys.stdin.read())))
        return 0
    if argv[:1] == ["git"] and len(argv) >= 3:
        from . import git

        do = {"selected": lambda: git.selected(argv[2], argv[3], argv[4], json.loads(argv[5]), argv[6]),
              "pr-status": lambda: git.pull_status(argv[2]),
              "undo": lambda: git.undo(argv[2], argv[3]),
              "commit": lambda: git.commit(argv[2], " ".join(argv[3:])),
              "credit": lambda: {"on": git.credit(argv[2], argv[3] if len(argv) > 3 else "")},
              "pr": lambda: git.pull_request(argv[2], " ".join(a for a in argv[3:] if a not in ("--draft", "--screens")),
                                             draft="--draft" in argv[3:], screens="--screens" in argv[3:]),
              "merge": lambda: _merged(git.merge_back(argv[2], manual=True), argv[2]),
              "update": lambda: git.update(argv[2]),
              "checkpoint": lambda: git.checkpoint(argv[2]),
              "rewind": lambda: git.rewind(argv[2], argv[3])}.get(argv[1])
        if not do:
            print("gyoza git copy|setup|branches|save|undo|commit|credit|pr|merge|update|checkpoint|rewind <folder> ...", file=sys.stderr)
            return 2
        print(json.dumps(do()))
        return 0
    if argv[:2] == ["project", "check"] and len(argv) == 3:
        print(json.dumps(check_project(argv[2])))
        return 0
    if argv[:2] == ["project", "add"] and len(argv) == 3:
        from . import agents

        path = str(add_project(argv[2]))
        agents.lead_of(path)
        print(json.dumps({"path": path}))
        return 0
    if argv == ["attach-image"]:
        from . import chat

        try:
            print(json.dumps({"path": str(chat.save_image(sys.stdin.read().strip()))}))
        except ValueError as e:
            print(f"Could not save the image: {e}", file=sys.stderr)
            return 1
        return 0
    if argv == ["wake"]:
        from . import mainchat

        mainchat.wake()
        return 0
    if argv == ["look-tools"]:
        from . import look

        look.server().run()
        return 0
    if argv == ["ask-tools"]:
        from . import ask, mainchat

        folder = os.environ.get("GYOZA_CHAT")
        (mainchat.server(folder) if folder else ask.server()).run()
        return 0
    fallback = {"chat", "setup", "run", "watch", "view", "drop", "approve", "sync", "status", "metrics", "import", "flag-server", "curator-server"}
    if argv[0] not in fallback or (argv[0] == "view" and argv[1:2] not in (["lessons"], ["conversations"], ["watch"], ["connections"])):
        print(f"gyoza: unknown command: {' '.join(argv)}", file=sys.stderr)
        print("Run gyoza --help for the commands.", file=sys.stderr)
        return 2
    if argv[:1] == ["chat"]:
        from . import ask, chat, mainchat
        from .git import copy_lock, pr_code

        c = argparse.ArgumentParser(prog="gyoza chat", description="send one message to Claude Code, Codex or Grok Build in a folder")
        c.add_argument("tool", choices=["claude", "codex", "grok"])
        c.add_argument("folder")
        c.add_argument("text")
        c.add_argument("--resume", default="", help="the session id to continue")
        c.add_argument("--fork", action="store_true", help="start a new thread from the resumed session")
        c.add_argument("--model", default="", help="a model from `gyoza view models`")
        c.add_argument("--effort", default="", help="how hard the model thinks, e.g. low, high")
        c.add_argument("--access", default="inherit", choices=["inherit", "plan", "ask", "edit", "full"])
        c.add_argument("--attach", action="append", default=[], help="a file for the agent to read (repeatable)")
        c.add_argument("--without", default="", help="start a Claude thread without: rules,connectors")
        c.add_argument("--off", default=None, help="connectors to leave off for this thread, comma-separated")
        c.add_argument("--browser", choices=["on", "off"], default="", help="Claude's Chrome use: on or off (default: as in Claude)")
        c.add_argument("--ask", action="store_true", help="a message to the app itself, with only its own tools")
        c.add_argument("--through", default="", help="last assistant message or Codex turn to include in a fork")
        c.add_argument("--handover", default="", help="continue this thread here with its summary, and link the two threads")
        c.add_argument("--title", default="", help="a short name for a new thread")
        c.add_argument("--live", action="store_true", help="read JSON replies on stdin")
        c.add_argument("--lead", action="store_true", help="a message to the lead of the project in the folder")
        c.add_argument("--main", action="store_true", help="a chat that can start threads; an empty folder means no project")
        c.add_argument("--scheduled", action="store_true", help=argparse.SUPPRESS)
        a = c.parse_args(argv[1:])
        if a.through and (not a.fork or not a.live or a.tool == "grok" or a.lead or a.ask):
            c.error("--through needs a live Claude or Codex fork")
        if a.access == "ask" and a.tool == "grok":
            c.error("Ask first requires Claude Code or Codex")
        if a.lead:
            return _lead_chat(a)
        if a.ask and a.tool == "grok":
            c.error("--ask requires Claude Code or Codex")
        if a.fork and not a.resume:
            c.error("--fork needs --resume")
        if a.handover and (a.fork or a.ask or a.lead):
            c.error("--handover starts a new thread on this tool; it cannot fork, ask, or go to a lead")
        if a.ask:
            ask.FOLDER.mkdir(parents=True, exist_ok=True)
            return chat.send(a.tool, str(ask.FOLDER), a.text, a.resume, model=a.model, ticket=False, asked=True)
        if a.main and not a.folder:
            mainchat.FOLDER.mkdir(parents=True, exist_ok=True)
        folder = Path(a.folder).expanduser() if a.folder or not a.main else mainchat.FOLDER
        with copy_lock(folder):
            untrusted = a.scheduled and folder.is_dir() and pr_code(folder)
            if folder.is_dir() and not untrusted:  # a removed folder is reported by chat.send, and must not be made again
                try:  # the agent starts with what Gyoza knows today; a chat still runs if the hub can't be reached
                    note = _refresh(folder, "codex" if a.tool in ("codex", "grok") else "claude-code")
                    print(json.dumps({"t": "knowledge", "text": note or "No person set, so no knowledge was added."}), flush=True)
                except Exception as e:  # noqa: BLE001
                    print(json.dumps({"t": "knowledge", "text": f"Could not load knowledge: {e}"[:300]}), flush=True)
            off = None if a.off is None else [x for x in a.off.split(",") if x]
            return chat.send(a.tool, str(folder), a.text, a.resume, model=a.model, effort=a.effort, access=a.access, attach=a.attach,
                             without=a.without.split(","), browser=a.browser, fork=a.fork, off=off, interactive=a.live, through=a.through,
                             main=a.main and a.tool != "grok", handover=a.handover, untrusted=untrusted, title=a.title)
    if argv[:1] == ["setup"]:
        dry = "--dry-run" in argv
        if dry and "--local" not in argv and not os.environ.get("LANGSMITH_API_KEY") and not sys.stdin.isatty():
            if any(flag in argv for flag in ("--email", "--company", "--endpoint")):
                raise SystemExit("A dry run with LangSmith options needs LANGSMITH_API_KEY, and no terminal is available "
                                 "to ask for the key. Set LANGSMITH_API_KEY, or run `gyoza setup --local --dry-run` to "
                                 "preview keeping learning on this computer.")
            argv = [*argv, "--local"]
        if not dry:
            setup_link()
        from knowledge_factory import cli as kf

        from .host import cron_missing

        if cron_missing() and not dry:  # the nightly step would crash; `gyoza host` runs it instead
            argv = [a for a in argv if a != "--nightly"]
        nightly_through_gyoza()
        code = kf.main(argv)
        if code == 0:
            print(daytime(dry))
        return code
    if not os.environ.get("KF_PERSON") and argv in (["status"], ["view", "lessons"]):
        if argv == ["status"]:
            print("Learning is off. Turn it on with `gyoza setup --local`, or from the app.")
        else:
            print(json.dumps([]))
        return 0
    if argv[:1] == ["sync"]:
        from . import knowledge

        knowledge.normalize_synced(argv[1:2])
    from knowledge_factory import cli as kf

    if argv[:1] == ["approve"]:  # the factory's own approve makes any commit live; only an approver may
        from knowledge_factory.config import label_scope, load_org
        from knowledge_factory.traces import pseudonym

        scope = label_scope(kf.parser().parse_args(argv).scope)
        if pseudonym(os.environ.get("KF_PERSON", "")) not in load_org().approvers(scope):
            print(f"You do not approve {scope}.", file=sys.stderr)
            return 1
        code = kf.main(argv)
        if code == 0:
            from . import knowledge

            knowledge.mark_approved(scope)
        return code
    if argv[:1] == ["run"]:
        from . import knowledge

        knowledge.hold_shared_levels()

    return kf.main(argv)


def nightly_through_gyoza() -> None:
    """The nightly job the factory's setup writes runs `gyoza run`, so the night run keeps Gyoza's rule that
    a change in a shared level goes live only with an approver's yes."""
    import subprocess
    from xml.sax.saxutils import escape

    from knowledge_factory import setup as kfs

    if getattr(kfs.nightly, "gyoza", False):
        return
    write = kfs.nightly

    def nightly(dry: bool, log: list[str], *args, **kw) -> None:
        kf, exe = str(Path(sys.executable).with_name("kf")), str(Path(sys.executable).with_name("gyoza"))
        start = len(log)
        write(dry, log, *args, **kw)
        log[start:] = [ln.replace(f"{kf} run", f"{exe} run").replace("(kf run nightly", "(gyoza run nightly") for ln in log[start:]]
        if dry:
            return
        if sys.platform == "darwin":
            plist = Path.home() / "Library" / "LaunchAgents" / f"{kfs.LABEL}.plist"
            if plist.exists():
                plist.write_text(plist.read_text().replace(f"<string>{escape(kf)}</string>", f"<string>{escape(exe)}</string>"))
                subprocess.run(["launchctl", "unload", str(plist)], capture_output=True, check=False)
                subprocess.run(["launchctl", "load", str(plist)], capture_output=True, check=False)
            return
        try:
            cur = subprocess.run(["crontab", "-l"], capture_output=True, text=True, check=False).stdout
        except OSError:
            return
        lines = [ln.replace(f"{kf} run", f"{exe} run") for ln in cur.splitlines()]
        last = max((i for i, ln in enumerate(lines) if f"{exe} run" in ln), default=-1)
        lines = [ln for i, ln in enumerate(lines) if f"{exe} run" not in ln or i == last]
        if lines != cur.splitlines():
            subprocess.run(["crontab", "-"], input="".join(ln + "\n" for ln in lines), text=True, check=False)

    nightly.gyoza = True
    kfs.nightly = nightly


if __name__ == "__main__":
    sys.exit(main())
