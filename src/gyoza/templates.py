"""Ready-made agents a person can start from: a public repo of folders, each with instructions.md and
skills/. The copy on this Mac is refreshed when the gallery opens and is at most a day old."""

from __future__ import annotations

import re
import shutil
import subprocess
import time
from pathlib import Path

REPO = "https://github.com/gyozahq/awesome-managed-deep-agents.git"
ROOT = Path.home() / ".gyoza" / "templates"
FRESH = 24 * 3600


def _fetch() -> None:
    """Replaces the copy with a new one. Without a network the old copy stays."""
    if ROOT.is_dir() and time.time() - ROOT.stat().st_mtime < FRESH:
        return
    new = ROOT.with_name("templates.new")
    shutil.rmtree(new, ignore_errors=True)
    new.parent.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(["git", "clone", "-q", "--depth", "1", REPO, str(new)], check=True, capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return
    shutil.rmtree(ROOT, ignore_errors=True)
    new.replace(ROOT)
    ROOT.touch()


def _section(text: str, title: str) -> str:
    found = re.search(rf"^## {title}\n(.*?)(?=^## |\Z)", text, re.MULTILINE | re.DOTALL)
    return found[1].strip() if found else ""


def listed() -> list[dict]:
    """Each template with what it does, its skills and the apps it can use."""
    _fetch()
    out = []
    for path in sorted((ROOT / "templates").glob("*/instructions.md")):
        text = path.read_text()
        title, _, rest = text.lstrip("# ").partition("\n")
        about = rest.strip().split("\n")[0].split(" You work for")[0]
        jobs = [re.sub(r"\s*\([a-z0-9-]+\)\.?$", "", j[2:]) for j in _section(text, "Your job").splitlines() if j.startswith("- ")]
        out.append({"id": path.parent.name, "name": title.strip(), "about": about, "jobs": jobs,
                    "apps": _section(text, "Apps").split(". ")[0].rstrip("."), "path": str(path.parent)})
    return out


def keep(template: str, agent: Path) -> str:
    """Copies the template's words into the agent, so a later change to the gallery never changes it."""
    source, dest = Path(template).expanduser(), agent / "template"
    shutil.rmtree(dest, ignore_errors=True)
    dest.mkdir(parents=True)
    if (source / "instructions.md").is_file():
        shutil.copy(source / "instructions.md", dest)
    for skill in source.glob("skills/*/SKILL.md"):
        if skill.parent.name != "playbooks":  # how the hosted version schedules itself; Gyoza has its own timer
            (dest / "skills" / skill.parent.name).mkdir(parents=True)
            shutil.copy(skill, dest / "skills" / skill.parent.name)
    return str(dest)
