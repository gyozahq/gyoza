"""`gyoza`: persistent agents and the app's views. Every other command is the knowledge factory's
(`gyoza run`, `gyoza watch`, `gyoza sync claude`, ...), so one command covers the whole setup.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from knowledge_factory import cli as kf

from . import agents


def _refresh(folder: Path, plan: str) -> None:
    """Give an agent's workspace the person's latest knowledge before it works."""
    from knowledge_factory.config import load_org
    from knowledge_factory.hub import Store
    from knowledge_factory.people import pull_here
    from knowledge_factory.traces import pseudonym

    who = os.environ.get("KF_PERSON")
    if who:
        org = load_org()
        pull_here(org, Store(org.hub_prefix), pseudonym(who), plan, folder)


def agent(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="gyoza agent", description="persistent agents: make one, or run the ones that are due")
    p.add_argument("action", choices=["new", "turn"])
    p.add_argument("name", nargs="?", default=None)
    p.add_argument("--goal", default="")
    p.add_argument("--every", type=int, default=60, help="minutes between turns")
    p.add_argument("--plan", default="claude-code", choices=["claude-code", "codex"])
    p.add_argument("--template", default="", help="a template folder with instructions.md and skills/")
    a = p.parse_args(argv)
    if a.action == "new":
        print(f"made {agents.new(a.name, a.goal, a.every, a.plan, a.template)}")
        return 0
    names = [a.name] if a.name else agents.due()
    if not names:
        print("No agent is due.")
    for name in names:
        out = agents.turn(name, refresh=_refresh)
        print(f"{name}: {out['note']} ({len(out['tasks'])} tasks: {', '.join(out['tasks']) or 'none'})")
    return 0


def setup_link() -> None:
    """One known place for this install, so the app finds it."""
    link = Path.home() / ".gyoza" / "gyoza"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.unlink(missing_ok=True)
    link.symlink_to(Path(sys.executable).with_name("gyoza"))


def main(argv: list[str] | None = None) -> int:
    from knowledge_factory.config import apply_env

    argv = sys.argv[1:] if argv is None else argv
    apply_env()  # the person's settings from kf.toml, as for every kf command
    if argv[:1] == ["agent"]:
        return agent(argv[1:])
    if argv[:2] == ["view", "agents"]:
        print(json.dumps(agents.overview(), default=str))
        return 0
    if argv[:1] == ["setup"] and "--dry-run" not in argv:
        setup_link()
    return kf.main(argv)


if __name__ == "__main__":
    sys.exit(main())
