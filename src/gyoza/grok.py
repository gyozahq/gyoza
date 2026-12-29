"""Grok Build streaming-json, saved in the message format both Gyoza readers already understand."""

import json
import re
import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path

from .model_names import model_name

ROOT = Path.home() / ".gyoza" / "grok"


def plans(env: dict) -> list[dict]:
    exe = shutil.which("grok", path=env["PATH"])
    if not exe:
        return [{"tool": "grok", "name": "Grok Build", "installed": False, "signed_in": False, "plan": "", "models": [], "efforts": []}]
    # The CLI has no login status command. `models` says so, and still exits 0.
    try:
        status = subprocess.run([exe, "models"], env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
        ready = status.returncode == 0 and b"not authenticated" not in status.stdout + status.stderr
    except (OSError, subprocess.TimeoutExpired):
        ready = False
    models = {}
    if ready:
        for line in status.stdout.decode(errors="replace").splitlines():
            match = re.fullmatch(r"\s*(?:Default model:\s*|[*-]\s+)?([\w.]+-[\w.:-]+)(?:\s+\(default\))?\s*", line)
            if match and not match[1].endswith(("-main", "-default")):
                mid = match[1]
                default = "Default model:" in line or "(default)" in line or line.strip().startswith("*")
                if mid not in models or default:
                    models[mid] = {"id": mid, "name": model_name(mid, default=default), "efforts": []}
    return [{"tool": "grok", "name": "Grok Build", "installed": True, "signed_in": ready, "plan": "",
             "models": sorted(models.values(), key=lambda m: (not m["name"].startswith("Default · "), not m["id"].startswith("grok-"))),
             "efforts": []}]


def path(session: str) -> Path | None:
    return ROOT / f"{session}.jsonl" if isinstance(session, str) and re.fullmatch(r"[\w-]{1,128}", session) else None


def records(lines, folder, prompt, access, model, source=""):
    """Combine text chunks between tools. Only the end event carries the session and aggregate usage.
    `source` is the session a fork copies, so the new file starts with that conversation."""
    rows = []
    chunks = []
    error = ""

    def message(role, content, **fields):
        row = {"type": role, "cwd": folder, "timestamp": datetime.now(UTC).isoformat(),
               "message": {"role": role, "content": content, **fields}}
        rows.append(row)
        return row

    message("user", prompt)["permissionMode"] = access
    for d in lines:
        kind = d.get("type")
        if kind == "text" and isinstance(d.get("data"), str):
            chunks.append(d["data"])
        if kind not in ("usage", "tool_call", "tool_call_update", "error", "end"):
            continue
        if chunks:
            yield message("assistant", [{"type": "text", "text": "".join(chunks)}])
            chunks.clear()
        if kind == "tool_call":
            yield message("assistant", [{"type": "tool_use", "id": d.get("toolCallId"),
                                         "name": d.get("toolName") or d.get("title"), "input": d.get("rawInput")}])
        elif kind == "tool_call_update" and d.get("status") in ("completed", "failed"):
            output = d.get("rawOutput", d.get("content", []))
            yield message("user", [{"type": "tool_result", "tool_use_id": d.get("toolCallId"),
                                    "content": output if isinstance(output, str) else json.dumps(output),
                                    "is_error": d["status"] == "failed"}])
        elif kind == "error":
            error = str(d.get("message") or "Grok Build failed")
            yield {"type": "assistant", "error": error}
        elif kind == "end":
            session = d.get("sessionId")
            target = path(session)
            if not target:
                error = error or "Grok Build returned no valid session id"
            if source and session == source:
                error = error or "Grok Build did not start a new session"
                target = None
            reason = d.get("stopReason")
            if reason != "end_turn":
                error = error or f"Grok Build stopped ({reason})"
            models = d.get("modelUsage") or {model or "grok": {}}
            usage = d.get("usage") or {}
            message("assistant", [], model=next(iter(models)), usage=usage)
            result = {"type": "result", "subtype": "error" if error else "success", "is_error": bool(error),
                      "result": error, "usage": usage, "modelUsage": models}
            if target:
                rows[0]["sessionId"] = session
                ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
                origin = path(source) if source and source != session else None
                if origin and origin.is_file() and not target.exists():
                    with target.open("w") as f:
                        for line in origin.read_text().splitlines():
                            try:
                                row = json.loads(line)
                            except json.JSONDecodeError:
                                continue
                            if isinstance(row, dict) and row.get("sessionId"):
                                row["sessionId"] = session
                            print(json.dumps(row, separators=(",", ":")), file=f)
                with target.open("a") as f:
                    for row in [*rows, result]:
                        print(json.dumps(row, separators=(",", ":")), file=f)
                yield {"type": "system", "subtype": "init", "session_id": session}
            yield result
            return
