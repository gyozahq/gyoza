"""Commands and skills the message box can offer: Gyoza's own actions, plus those the chosen
agent can run in this folder. Interactive-only agent commands are left out."""

from __future__ import annotations

from pathlib import Path

import yaml

# Built-in Claude Code commands that run under `claude -p`, which is how Gyoza sends a message.
# `/model` and `/rename` are Gyoza's own actions below. `/help`, `/resume` and the rest of the
# terminal-only list are not offered.
CLAUDE = (
    ("clear", "Start a new conversation with empty context"),
    ("compact", "Summarize the conversation to free up context"),
    ("context", "Show what is filling the context window"),
    ("usage", "Show session cost, plan limits and stats"),
    ("cost", "Show session cost"),
    ("effort", "Set how hard the model thinks"),
    ("recap", "Write a one-line summary of the session"),
    ("goal", "Keep working until a condition holds"),
    ("init", "Write a starter CLAUDE.md for the repository"),
    ("mcp", "List connectors and their state"),
    ("loop", "Run a prompt again while the session is open"),
    ("code-review", "Review the current diff or a pull request"),
    ("security-review", "Review the branch for security problems"),
)

# Actions Gyoza itself carries out. Compact is listed for Claude because sending `/compact` works.
GYOZA = (
    ("model", "Set the model for the next message", ""),
    ("access", "Plan, ask first, edit files, or full access", ""),
    ("review", "Show what changed in this folder", ""),
    ("compact", "Summarize the conversation to free up context", "claude"),
    ("fork", "Work in its own copy of the repo", ""),
    ("rename", "Rename this thread", ""),
)


def _meta(path: Path) -> dict:
    """Name and description from a skill or command file's frontmatter."""
    try:
        text = path.read_text(errors="replace")
    except OSError:
        return {}
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    try:
        out = yaml.safe_load(text[3:end])
    except yaml.YAMLError:  # a colon inside an unquoted value: read it line by line
        out = {k.strip(): v.strip() for k, _, v in (ln.partition(":") for ln in text[3:end].splitlines()) if v}
    return {k: " ".join(str(v).split()) for k, v in out.items() if v} if isinstance(out, dict) else {}


def _about(path: Path, fallback: str) -> str:
    return (_meta(path).get("description") or fallback)[:160]


def _claude_files(folder: Path) -> list[dict]:
    """Project and user skills and custom commands Claude Code loads for this folder."""
    found: dict[str, dict] = {}
    roots = [folder / ".claude", Path.home() / ".claude"]
    for root in roots:
        commands = root / "commands"
        if commands.is_dir():
            for path in sorted(commands.rglob("*.md")):
                name = ":".join(path.relative_to(commands).with_suffix("").parts)
                found.setdefault(name, {"name": name, "about": _about(path, "Custom command"),
                                        "kind": "command", "insert": f"/{name}"})
        skills = root / "skills"
        if skills.is_dir():
            for path in sorted(skills.glob("*/SKILL.md")):
                meta = _meta(path)
                name = meta.get("name") or path.parent.name
                found[name] = {"name": name, "about": (meta.get("description") or "Skill")[:160],
                               "kind": "skill", "insert": f"/{name}"}
    return list(found.values())


def _repo(folder: Path) -> Path:
    for path in [folder, *folder.parents]:
        if (path / ".git").exists():
            return path
    return folder


def _codex_skills(folder: Path) -> list[dict]:
    """Skills Codex loads: this folder up to the repo root, then the person's own."""
    found: dict[str, dict] = {}
    roots = []
    top = _repo(folder)
    for path in [folder, *folder.parents]:
        roots.append(path)
        if path == top:
            break
    roots += [Path.home()]
    for root in roots:
        for skills in (root / ".agents" / "skills", root / ".codex" / "skills"):
            if not skills.is_dir():
                continue
            for path in sorted(skills.glob("*/SKILL.md")):
                meta = _meta(path)
                name = meta.get("name") or path.parent.name
                found.setdefault(name, {"name": name, "about": (meta.get("description") or "Skill")[:160],
                                        "kind": "skill", "insert": f"${name}"})
    return list(found.values())


def listed(folder: str, tool: str = "claude") -> list[dict]:
    """The `/` list for one agent in one folder, Gyoza's actions first."""
    tool = tool if tool in ("codex", "grok") else "claude"
    here = Path(folder).expanduser() if folder else Path()
    out = [{"name": name, "about": about, "kind": "gyoza", "insert": f"/{name}"}
           for name, about, only in GYOZA if not only or only == tool]
    if tool == "grok":
        return out
    seen = {item["name"] for item in out}
    extra = _codex_skills(here) if tool == "codex" else (
        [{"name": name, "about": about, "kind": "command", "insert": f"/{name}"} for name, about in CLAUDE]
        + _claude_files(here))
    for item in extra:
        if item["name"] not in seen:
            out.append(item)
            seen.add(item["name"])
        elif item["kind"] == "skill":
            # A skill with the same name replaces a built-in command.
            out = [item if x["name"] == item["name"] and x["kind"] != "gyoza" else x for x in out]
    return out
