"""The workspace: the people building together and the chats each one shares. Kept in ~/.gyoza/workspace.json
on this computer. Teammates see the shared part once it is connected to a repo (see space.py)."""

from __future__ import annotations

import getpass
import json
import os
import pwd
import re
import time
from pathlib import Path

def path() -> Path:
    return Path.home() / ".gyoza" / "workspace.json"


def _me() -> str:
    """This Mac's user: the full account name if set, else the login name."""
    user = getpass.getuser()
    try:
        full = pwd.getpwnam(user).pw_gecos.split(",")[0].strip()
    except KeyError:
        full = ""
    return full or user


def load() -> dict:
    """The workspace, made on first use with this Mac's user as its owner."""
    p = path()
    if p.exists():
        return json.loads(p.read_text())
    me = _me()
    return save({"name": f"{me}'s workspace", "me": {"name": me},
                 "members": [{"name": me, "role": "owner", "joined": int(time.time())}],
                 "shared": {"chats": []}})


def save(ws: dict) -> dict:
    p = path()
    p.parent.mkdir(parents=True, exist_ok=True)
    new = p.with_suffix(".new")
    new.write_text(json.dumps(ws, indent=2))
    os.replace(new, p)
    return ws


def view() -> dict:
    ws = load()
    me, space = ws["me"], ws.get("space") or {}
    return {"name": ws["name"], "space": space.get("url", ""), "synced": space.get("at", 0),
            "messages": bool(space.get("messages")), "me": me,
            "members": [{**m, "you": m["id"] == me.get("id") if m.get("id") else m["name"] == me["name"]} for m in ws["members"]]}


def rename(name: str) -> dict:
    ws = load()
    ws["name"] = name.strip() or ws["name"]
    return save(ws)


def set_me(name: str) -> dict:
    """Changes the name this Mac's person goes by, in the member list too."""
    ws = load()
    old, new = ws["me"]["name"], name.strip()
    if not new:
        raise SystemExit("A name is needed.")
    for m in ws["members"]:
        if m["name"] == old:
            m["name"] = new
    ws["me"]["name"] = new
    return save(ws)


def share_chat(chat: str, to: str, title: str = "") -> dict:
    """Sets who sees one chat: `org`, `team:<name>`, or `off` for only the person."""
    if to not in ("org", "off") and not re.fullmatch(r"team:[a-z0-9][a-z0-9-]{0,40}", to):
        raise SystemExit("A chat can be shared with org or team:<name>, or off.")
    ws = load()
    chats = [c for c in ws.setdefault("shared", {"chats": []})["chats"] if c["id"] != chat]
    if to != "off":
        chats.append({"id": chat, "with": to, "title": title, "by": ws["me"]["name"], "at": int(time.time())})
    ws["shared"]["chats"] = chats
    return save(ws)


def shared() -> dict:
    return load().get("shared", {"chats": []})
