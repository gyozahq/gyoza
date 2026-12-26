"""What Claude Code and Codex load for one project: instruction files, skills, subagents and hooks.
Only names, event and matcher names, and paths of files that exist. Settings values stay unread."""

from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

from .commands import _meta, _repo

# A hook command may be a path, or a short shell line that names one. Only a real file is kept.
_TOKEN = re.compile(r"[^\s'\"]+")


def listed(folder: str) -> dict:
    """Claude and Codex files this folder loads. Missing files are left out."""
    root = Path(folder).expanduser().resolve()
    if not root.is_dir():
        raise SystemExit(f"no such folder: {folder}")
    home = Path.home()
    return {"claude": _claude(root, home), "codex": _codex(root, home)}


def _claude(root: Path, home: Path) -> dict:
    files = [
        *_named(root, root, home, "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude/CLAUDE.md"),
        *_named(home, root, home, ".claude/CLAUDE.md"),
        *_rules(root / ".claude" / "rules", root, home),
        *_rules(home / ".claude" / "rules", root, home),
    ]
    return {
        "instructions": files,
        "skills": _skills([root / ".claude" / "skills", home / ".claude" / "skills"], root, home),
        "subagents": _mds([root / ".claude" / "agents", home / ".claude" / "agents"], root, home),
        "hooks": _claude_hooks(root, home),
    }


def _codex(root: Path, home: Path) -> dict:
    files = [*_walk_named(root, home, "AGENTS.md"), *_named(home, root, home, ".codex/AGENTS.md")]
    skill_roots = []
    top = _repo(root)
    for path in [root, *root.parents]:
        skill_roots += [path / ".agents" / "skills", path / ".codex" / "skills"]
        if path == top:
            break
    skill_roots += [home / ".agents" / "skills", home / ".codex" / "skills"]
    return {
        "instructions": files,
        "skills": _skills(skill_roots, root, home),
        "subagents": _tomls([root / ".codex" / "agents", home / ".codex" / "agents"], root, home),
        "hooks": _codex_hooks(root, home),
    }


def _named(base: Path, root: Path, home: Path, *rels: str) -> list[dict]:
    return [item for rel in rels if (item := _file(base / rel, root, home, Path(rel).name))]


def _walk_named(root: Path, home: Path, name: str) -> list[dict]:
    found, top = [], _repo(root)
    for path in [root, *root.parents]:
        if item := _file(path / name, root, home, name):
            found.append(item)
        if path == top:
            break
    return found


def _rules(folder: Path, root: Path, home: Path) -> list[dict]:
    if not folder.is_dir():
        return []
    return [item for path in sorted(folder.rglob("*.md")) if (item := _file(path, root, home, path.name))]


def _skills(roots: list[Path], root: Path, home: Path) -> list[dict]:
    found, seen = [], set()
    for folder in roots:
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*/SKILL.md")):
            item = _file(path, root, home, _meta(path).get("name") or path.parent.name)
            if item and item["shown"] not in seen:
                seen.add(item["shown"])
                found.append(item)
    return found


def _mds(roots: list[Path], root: Path, home: Path) -> list[dict]:
    found, seen = [], set()
    for folder in roots:
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.md")):
            item = _file(path, root, home, _meta(path).get("name") or path.stem)
            if item and item["shown"] not in seen:
                seen.add(item["shown"])
                found.append(item)
    return found


def _tomls(roots: list[Path], root: Path, home: Path) -> list[dict]:
    found, seen = [], set()
    for folder in roots:
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.toml")):
            name = path.stem
            try:
                data = tomllib.loads(path.read_text())
                if isinstance(data.get("name"), str) and data["name"].strip():
                    name = data["name"].strip()
            except (OSError, tomllib.TOMLDecodeError):
                pass
            item = _file(path, root, home, name)
            if item and item["shown"] not in seen:
                seen.add(item["shown"])
                found.append(item)
    return found


def _claude_hooks(root: Path, home: Path) -> list[dict]:
    files = [home / ".claude" / "settings.json", root / ".claude" / "settings.json", root / ".claude" / "settings.local.json"]
    return [hook for path in files for hook in _hooks_in(_json(path).get("hooks"), path, root, home)]


def _codex_hooks(root: Path, home: Path) -> list[dict]:
    out = []
    for path in (home / ".codex" / "hooks.json", root / ".codex" / "hooks.json"):
        data = _json(path)
        out += _hooks_in(data.get("hooks", data) if data else None, path, root, home)
    for path in (home / ".codex" / "config.toml", root / ".codex" / "config.toml"):
        out += _hooks_in(_toml(path).get("hooks"), path, root, home)
    return out


def _hooks_in(hooks, source: Path, root: Path, home: Path) -> list[dict]:
    """Event and matcher names from one settings file, plus a script path when that file exists."""
    if not isinstance(hooks, dict) or not source.is_file():
        return []
    src = _file(source, root, home, source.name)
    if not src:
        return []
    out = []
    for event, groups in hooks.items():
        if not isinstance(event, str) or not isinstance(groups, list):
            continue
        for group in groups:
            if not isinstance(group, dict):
                continue
            matcher = group.get("matcher") if isinstance(group.get("matcher"), str) else ""
            handlers = group.get("hooks") if isinstance(group.get("hooks"), list) else [group]
            for handler in handlers:
                if not isinstance(handler, dict):
                    continue
                script = _script(handler.get("command"), root, home)
                item = {"event": event, "matcher": matcher, "file": src["shown"],
                        "folder": src["folder"], "path": src["path"], "shown": src["shown"]}
                if script:
                    item.update(script)
                out.append(item)
    return out


def _script(command, root: Path, home: Path) -> dict | None:
    if not isinstance(command, str) or not command.strip():
        return None
    text = command.replace("${CLAUDE_PROJECT_DIR}", str(root)).replace("$CLAUDE_PROJECT_DIR", str(root))
    for token in [text.strip().strip("'\""), *_TOKEN.findall(text)]:
        path = Path(token).expanduser()
        if not path.is_absolute():
            path = root / path
        if item := _file(path, root, home, path.name):
            return item
    return None


def _file(path: Path, root: Path, home: Path, name: str) -> dict | None:
    """A file that exists, with the folder and relative path the app can open. Else None."""
    try:
        resolved = path.expanduser().resolve()
    except OSError:
        return None
    if not resolved.is_file():
        return None
    for base in (root, home):
        try:
            rel = resolved.relative_to(base.resolve())
        except ValueError:
            continue
        if ".." in rel.parts:
            continue
        shown = str(rel) if base.resolve() == root.resolve() else f"~/{rel}"
        return {"name": name, "folder": str(base.resolve()), "path": str(rel), "shown": shown}
    return {"name": name, "folder": "", "path": "", "shown": str(resolved)}


def _json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _toml(path: Path) -> dict:
    try:
        data = tomllib.loads(path.read_text())
    except (OSError, tomllib.TOMLDecodeError):
        return {}
    return data if isinstance(data, dict) else {}
