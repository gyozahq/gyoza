"""The workspace: the people building together, the invite links that let more join, and what
each person shares with the rest (chats, skills, knowledge). Kept in ~/.gyoza/workspace.json on
this Mac; nothing is sent anywhere yet.
"""

from __future__ import annotations

import getpass
import json
import pwd
import re
import secrets
import time
from pathlib import Path

SHARING = {"chats": ("private", "workspace"), "skills": ("ask", "workspace", "private"),
           "knowledge": ("ask", "workspace", "private")}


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
                 "invites": [], "sharing": {"chats": "private", "skills": "ask", "knowledge": "ask"},
                 "shared": {"chats": []}})


def save(ws: dict) -> dict:
    p = path()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(ws, indent=2))
    return ws


def view() -> dict:
    ws = load()
    me = ws["me"]["name"]
    return {"name": ws["name"], "local_only": True, "me": ws["me"],
            "members": [{**m, "you": m["name"] == me} for m in ws["members"]],
            "invites": ws["invites"], "sharing": ws["sharing"]}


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


def invite() -> dict:
    """A new join link. Anyone with it can ask to join once sync exists."""
    ws = load()
    code = secrets.token_urlsafe(9)
    ws["invites"].append({"code": code, "created": int(time.time())})
    save(ws)
    return {"link": f"gyoza://join/{code}"}


def revoke(code: str) -> dict:
    ws = load()
    ws["invites"] = [i for i in ws["invites"] if i["code"] != code]
    return save(ws)


def remove(member: str) -> dict:
    """Removes a member. The owner can't be removed."""
    ws = load()
    if any(m["name"] == member and m["role"] == "owner" for m in ws["members"]):
        raise SystemExit("The owner can't be removed.")
    ws["members"] = [m for m in ws["members"] if m["name"] != member]
    return save(ws)


def sharing(kind: str, value: str) -> dict:
    """Sets the default for one kind of thing: who sees new chats, skills or knowledge."""
    if value not in SHARING.get(kind, ()):
        raise SystemExit(f"{kind} can be: {', '.join(SHARING.get(kind, ())) or 'chats, skills or knowledge'}")
    ws = load()
    ws["sharing"][kind] = value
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
