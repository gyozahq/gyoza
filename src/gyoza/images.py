"""The images in a chat, kept as file paths: ones the person attached, ones a tool returned, and ones the
agent wrote. The page asks for each picture by its path when it comes into view.
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
from pathlib import Path

SAVED = Path.home() / ".gyoza" / "images"
ATTACHED = "\n\nAttached files (read them):\n"
ENDINGS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")
LARGEST = 40_000_000  # bytes of one image the page will load


def _kind(head: bytes) -> str:
    """The image type a file's first bytes show, or nothing if it is not an image."""
    for start, kind in ((b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpeg"), (b"GIF8", "gif")):
        if head.startswith(start):
            return kind
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return "svg+xml" if b"<svg" in head else ""


def data_url(path: str) -> str:
    """One image file as text the page can show. Any other file is refused."""
    p = Path(path)
    if not p.is_file() or p.stat().st_size > LARGEST:
        raise ValueError("no such image, or it is too big to show")
    data = p.read_bytes()
    if not (kind := _kind(data[:2000])):
        raise ValueError("not an image")
    return f"data:image/{kind};base64,{base64.b64encode(data).decode()}"


def _save(data: str) -> str:
    """Keeps an image that is only inside the chat file as a file of its own, named by its content."""
    try:
        kind = _kind(base64.b64decode(data[:2000]))
        path = SAVED / f"{hashlib.sha256(data.encode()).hexdigest()[:24]}.{kind.split('+')[0]}"
        if kind and not path.exists():
            SAVED.mkdir(parents=True, exist_ok=True, mode=0o700)
            part = path.with_suffix(f".{os.getpid()}")
            part.write_bytes(base64.b64decode(data))
            part.replace(path)
        return str(path) if kind else ""
    except (ValueError, OSError):
        return ""


def inline(v) -> list[str]:
    """Saves every image found inside a message or tool result and gives their paths."""
    if isinstance(v, list):
        return [p for x in v for p in inline(x)]
    if not isinstance(v, dict):
        return []
    if v.get("type") not in ("image", "input_image"):
        return [p for x in v.values() for p in inline(x)]
    source = v.get("source") if isinstance(v.get("source"), dict) else v
    data = source.get("data") or str(v.get("image_url") or "").partition(";base64,")[2]
    path = _save(data) if isinstance(data, str) and data else ""
    return [path] if path else []


def attached(text: str) -> tuple[str, list[str]]:
    """A request without the images listed under it, and those images. Other attached files stay listed."""
    said, mark, tail = text.rpartition(ATTACHED)
    lines = tail.splitlines()
    if not mark or not all(x.startswith("- ") for x in lines):
        return text, []
    pics = [x for x in lines if x.lower().endswith(ENDINGS)]
    rest = [x for x in lines if x not in pics]
    return said + (mark + "\n".join(rest) if rest else ""), [x[2:] for x in pics]


def _words(v):
    if isinstance(v, str):
        yield from re.split(r"[\s\"'`()<>\[\]|;,=]+", v)
        for quoted in re.findall(r"\"([^\"\n]{1,300})\"|'([^'\n]{1,300})'|`([^`\n]{1,300})`", v):  # names with spaces
            yield from quoted
    elif isinstance(v, (dict, list)):
        for x in v.values() if isinstance(v, dict) else v:
            yield from _words(x)


def named(v, cwd: str) -> dict[str, float]:
    """The image files that some text or tool input names and that exist, with when each was last written."""
    out = {}
    for w in _words(v):
        w = w.removeprefix("file://").strip("*").rstrip(".:!?")
        if w.lower().endswith(ENDINGS):
            path = os.path.normpath(os.path.join(cwd, os.path.expanduser(w)))
            try:
                out[path] = os.stat(path).st_mtime
            except (OSError, ValueError):
                continue
    return out


def known(paths: list[str]) -> set:
    """Images already shown, each with when it was written, so a newer version of one still shows."""
    return {(p, os.stat(p).st_mtime) for p in paths if os.path.isfile(p)}


def written(v, cwd: str, start: float, end: float) -> list[str]:
    """The named images written between two times, so a file that is only mentioned does not count."""
    return [p for p, at in named(v, cwd).items() if start - 1 <= at <= end + 2]


def of_step(said, result, cwd: str, start: float, end: float, shown: set) -> list[str]:
    """The images one tool call gave: files it wrote, else those in its result. `said` is its input and output
    text. `shown` holds what the turn already shows, so reading a picture back does not repeat it."""
    files = named(said, cwd)
    new = [p for p in written(said, cwd, start, end) if (p, files.get(p)) not in shown]
    repeat = any(f in shown for f in files.items())
    shown.update((p, files.get(p)) for p in new)
    return new or ([] if repeat else inline(result))
