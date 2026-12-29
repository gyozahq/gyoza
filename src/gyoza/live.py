"""One agent process, with replies from the window multiplexed onto its JSON stream."""

import difflib
import hashlib
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

FOLLOW_UP_SECONDS = 10
BACKGROUND_SECONDS = 600


def mailbox(folder):
    return Path.home() / ".gyoza" / "waiting" / hashlib.sha256(str(Path(folder).resolve()).encode()).hexdigest()


def requests(folder, reply=None):
    """The project page can answer a ticket even when the lead started it outside this window."""
    result = []
    for path in mailbox(folder).glob("*.json"):
        try:
            prompt = json.loads(path.read_text())
            os.kill(prompt["pid"], 0)
        except (OSError, ValueError):
            continue
        if path.with_suffix(".reply").exists():
            continue
        if not reply:
            result.append(prompt)
        elif reply.get("token") == path.stem and reply.get("id") == prompt["id"]:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(reply))
            tmp.replace(path.with_suffix(".reply"))
            return True
    if reply:
        raise SystemExit("This request has ended")
    return result


def exchange(process, records, protocol, background="", *, folder="", tool="", session=""):
    events = queue.Queue()
    where = background or folder
    lock = threading.Lock()
    state = {"session": session or ""}
    prompts: dict[str, tuple[Path, Path]] = {}
    by_id: dict[str, str] = {}

    def note(record):
        try:
            if record.get("type") == "system" and record.get("subtype") == "init":
                found = record.get("session_id")
            elif record.get("id") == "thread":
                found = ((record.get("result") or {}).get("thread") or {}).get("id")
            else:
                return
        except AttributeError:
            return
        if found:
            with lock:
                state["session"] = found

    def cleanup(token):
        with lock:
            item = prompts.pop(token, None)
            for key, value in list(by_id.items()):
                if value == token:
                    by_id.pop(key, None)
        if item:
            item[0].unlink(missing_ok=True)
            item[1].unlink(missing_ok=True)

    def drop(key):
        with lock:
            token = by_id.pop(key, None)
        if token:
            cleanup(token)

    def save_prompt(event):
        token = uuid.uuid4().hex
        path = mailbox(where) / (token + ".json")
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        response = path.with_suffix(".reply")
        with lock:
            meta = {"folder": where, "tool": tool, "session": state["session"]}
            prompts[token] = (path, response)
            by_id[str(event.get("id") or "")] = token
        path.write_text(json.dumps({**event, "token": token, "pid": os.getpid(), **meta}))
        return token, path, response

    def watch(token, path, response):
        while process.poll() is None:
            if response.exists():
                try:
                    reply = json.loads(response.read_text())
                except (OSError, ValueError):
                    reply = None
                cleanup(token)
                if reply is not None:
                    events.put(("window", reply))
                return
            if not path.exists():
                return
            time.sleep(0.15)
        cleanup(token)

    def read(source, pipe):
        try:
            for record in records(pipe):
                if source == "agent":
                    note(record)
                else:
                    drop(str(record.get("id") or ""))
                events.put((source, record))
        finally:
            events.put((source, None))

    def write(**message):
        print(json.dumps(message), file=process.stdin, flush=True)

    threading.Thread(target=read, args=("agent", process.stdout), daemon=True).start()
    if not background:
        threading.Thread(target=read, args=("window", sys.stdin), daemon=True).start()
    errors = []

    def drain():
        for line in process.stderr:
            errors[:] = [line.strip()]

    threading.Thread(target=drain, daemon=True).start()
    try:
        for event in protocol(write, events):
            if event.get("t") == "error" and event["text"].startswith("agent closed") and errors:
                event["text"] = errors[-1][:600]
            if event.get("t") in ("approval", "question") and where:
                token, path, response = save_prompt(event)
                if background:
                    try:
                        while not response.exists() and process.poll() is None:
                            time.sleep(0.15)
                        if not response.exists():
                            break
                        reply = json.loads(response.read_text())
                        if reply.get("stop"):
                            yield {"t": "error", "text": "Stopped"}
                            return
                        events.put(("window", reply))
                    finally:
                        cleanup(token)
                else:
                    threading.Thread(target=watch, args=(token, path, response), daemon=True).start()
                    yield event
            else:
                yield event
    except (BrokenPipeError, OSError, ValueError, KeyError):
        name = {"claude": "Claude", "codex": "Codex", "grok": "Grok"}.get(tool, "The agent")
        yield {"t": "error", "text": f"{name} stopped before Gyoza could confirm it received the message. "
                                     "It may or may not have started on it, so check before sending again."}
    finally:
        with lock:
            left = list(prompts)
        for token in left:
            cleanup(token)
        try:
            process.stdin.close()
            process.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            process.terminate()


def pending() -> list[dict]:
    """Unanswered prompts from chats running now, with the thread and folder each came from."""
    out: list[dict] = []
    root = Path.home() / ".gyoza" / "waiting"
    for path in root.glob("*/*.json"):
        if path.with_suffix(".reply").exists():
            continue
        try:
            prompt = json.loads(path.read_text())
            os.kill(int(prompt["pid"]), 0)
        except (OSError, ValueError, KeyError, TypeError):
            continue
        row = dict(prompt)
        row["token"] = row.get("token") or path.stem
        row.setdefault("t", "approval")
        row["at"] = path.stat().st_mtime
        if not row.get("chat"):
            from . import chat as chatm

            row["chat"] = chatm.saved(str(row.get("tool") or ""), str(row.get("session") or ""))
            if not row["chat"] and row.get("folder"):
                from . import local

                row["chat"] = next((c["id"] for c in local.chats(1) if c.get("cwd") == row["folder"]), "")
        out.append(row)
    return sorted(out, key=lambda r: r.get("at", 0))


def question(key, inputs):
    return {"t": "question", "id": key, "questions": [
        {"id": q.get("id") or q["question"], "text": q["question"], "options": q.get("options") or [],
         "multi": bool(q.get("multiSelect")), "secret": bool(q.get("isSecret"))}
        for q in inputs["questions"]]}


def grant(session, name, data, folder):
    # Keep only a fingerprint of this exact action, scoped to this session and working folder.
    raw = json.dumps([session, str(Path(folder).resolve()), name, data], sort_keys=True)
    return Path.home() / ".gyoza" / "approvals" / hashlib.sha256(raw.encode()).hexdigest()


def allowed(path, decision):
    if decision == "thread":
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600)
    return decision in ("once", "thread")


def approval(key, name, data):
    info = dict(data)
    body = info.pop("command", "")
    if name == "File change":
        body = "\n".join(f'{c["path"]} ({c["kind"]})\n{c["diff"]}' for c in info.pop("changes"))
    elif name == "Edit":
        before = info.pop("old_string", "").split("\n")
        after = info.pop("new_string", "").split("\n")
        body = "\n".join(difflib.unified_diff(before, after, "before", "after", lineterm=""))
    elif name == "Write":
        body = info.pop("content", "")
    if not isinstance(body, str):
        body = json.dumps(body, ensure_ascii=False, indent=2)
    detail = json.dumps(info, ensure_ascii=False, indent=2) if info else ""
    return {"t": "approval", "id": key, "name": name, "text": "\n".join(filter(None, [detail, body]))}


def claude(write, events, text, access, folder):
    def say(words):
        write(type="user", message={"role": "user", "content": words}, parent_tool_use_id=None, session_id="")

    def answer(key, result):
        write(type="control_response", response={"subtype": "success", "request_id": key, "response": result})

    pending = {}
    session = ""
    turns = 1
    deadline = None
    background_until = None
    tasks = set()
    notified = False
    say(text)
    while True:
        try:
            source, d = events.get(timeout=max(0, deadline - time.monotonic()) if deadline else None)
        except queue.Empty:
            if tasks:
                yield {"t": "error", "text": "Background tasks did not finish before the wait limit."}
            return
        if d is None:
            if source == "window" and (tasks or background_until):
                continue
            if deadline:
                return
            yield {"t": "error", "text": f"{source} closed before Claude finished"}
            return
        if source == "agent" and not d.get("parent_tool_use_id") and d.get("type") in ("stream_event", "assistant", "control_request"):
            deadline = None
        if source == "window":
            if d.get("steer"):
                say(d["steer"])
                turns += 1
                deadline = None
                yield {"t": "steered", "text": d["steer"]}
                continue
            key = d.get("id")
            if key not in pending:
                continue
            data, path = pending.pop(key)
            if path is None:
                answer(key, {"behavior": "allow", "updatedInput": {**data, "answers": d["answers"]}})
            elif allowed(path, d.get("decision")):
                answer(key, {"behavior": "allow", "updatedInput": data})
            else:
                answer(key, {"behavior": "deny", "message": "The person declined this action."})
            yield {"t": "resolved", "id": key}
        elif d["type"] == "stream_event" and not d.get("parent_tool_use_id"):
            delta = d["event"].get("delta") or {}
            if delta.get("type") == "text_delta":
                yield {"t": "delta", "text": delta["text"]}
        elif d["type"] == "control_request":
            key, req = d["request_id"], d["request"]
            data = req.get("input") or {}
            if req.get("subtype") == "can_use_tool" and req.get("tool_name") == "AskUserQuestion":
                pending[key] = data, None
                yield question(key, data)
            # Before Claude names its session, a grant could not be kept to one thread, so the request is denied.
            elif req.get("subtype") == "can_use_tool" and session and not (req.get("tool_name") == "ExitPlanMode" and access == "plan"):
                name = req["tool_name"]
                path = grant(session, name, data, folder)
                if path.exists():
                    answer(key, {"behavior": "allow", "updatedInput": data})
                else:
                    pending[key] = data, path
                    yield approval(key, name, data)
            else:
                answer(key, {"behavior": "deny", "message": "Permission denied"})
        elif d["type"] == "control_cancel_request":
            pending.pop(d["request_id"], None)
            yield {"t": "resolved", "id": d["request_id"]}
        else:
            if d.get("subtype") == "init":
                session = d["session_id"]
            if d["type"] == "system":
                had_tasks = bool(tasks)
                if d.get("subtype") == "background_tasks_changed":
                    tasks = {task["task_id"] for task in d.get("tasks", [])}
                elif d.get("subtype") == "task_started":
                    tasks.add(d["task_id"])
                elif d.get("subtype") == "task_notification":
                    tasks.discard(d["task_id"])
                    notified = True
                if had_tasks and not tasks and deadline == background_until and deadline is not None:
                    deadline = time.monotonic() + FOLLOW_UP_SECONDS
            yield d
            if d["type"] == "result":
                turns = max(0, turns - 1)
                if not turns and not tasks and not notified:
                    return
                now = time.monotonic()
                if tasks and not d.get("is_error"):
                    background_until = background_until or now + BACKGROUND_SECONDS
                    deadline = background_until
                else:
                    deadline = now + FOLLOW_UP_SECONDS
                    background_until = None
                notified = False


def codex(write, events, text, options, resume, fork, pictures):
    write(id="init", method="initialize", params={"clientInfo": {"name": "gyoza", "version": "1"},
                                                 "capabilities": {"experimentalApi": True}})
    pending = {}
    session = ""
    usage = {}
    totals = None
    last_prompt = 0
    window = 0
    changes = {}
    turn_id = ""
    waiting = []
    steering = {}
    questions = {}
    while True:
        source, d = events.get()
        if d is None:
            yield {"t": "error", "text": f"{source} closed before Codex finished"}
            return
        key = d.get("id")
        if source == "window":
            if d.get("steer"):
                waiting.append(d["steer"])
            elif key in questions:
                titles = questions.pop(key)
                answers = d["answers"]
                waiting.append(answers[titles[0]] if len(titles) == 1 else
                               "\n".join(f"{title} {answers[title]}" for title in titles))
                yield {"t": "resolved", "id": key}
            elif key not in pending:
                continue
            else:
                ident, path = pending.pop(key)
                if path is None:
                    write(id=ident, result={"answers": {k: {"answers": [v]} for k, v in d["answers"].items()}})
                else:
                    write(id=ident, result={"decision": "accept" if allowed(path, d.get("decision")) else "decline"})
                yield {"t": "resolved", "id": key}
                continue
        method, params = d.get("method"), d.get("params") or {}
        if source == "window" or key == "turn" and "result" in d:
            if source == "agent":
                turn_id = d["result"]["turn"]["id"]
            while waiting and turn_id:
                ident = uuid.uuid4().hex
                steering[ident] = waiting.pop(0)
                write(id=ident, method="turn/steer", params={"threadId": session, "expectedTurnId": turn_id,
                      "input": [{"type": "text", "text": steering[ident]}]})
            continue
        if key in steering:
            words = steering.pop(key)
            if "error" in d:
                yield {"t": "error", "text": "Could not steer: " + words}
            else:
                yield {"t": "steered", "text": words}
            continue
        if "error" in d:
            yield {"type": "error", "error": d["error"]}
            return
        if method and key is not None:
            if method == "item/tool/requestUserInput":
                pending[str(key)] = key, None
                yield question(str(key), params)
            elif method in ("item/commandExecution/requestApproval", "item/fileChange/requestApproval"):
                name = "Command" if "commandExecution" in method else "File change"
                data = {k: params[k] for k in ("command", "cwd", "networkApprovalContext", "grantRoot", "environmentId") if params.get(k)}
                if name == "File change":
                    data["changes"] = changes.get(params["itemId"])
                if options["approvalPolicy"] == "never" or not session or not (data.get("command") or data.get("changes") or data.get("networkApprovalContext")):
                    write(id=key, result={"decision": "decline"})
                    continue
                path = grant(session, name, data, options["cwd"])
                if path.exists():
                    write(id=key, result={"decision": "accept"})
                else:
                    pending[str(key)] = key, path
                    yield approval(str(key), name, {**data, "reason": params.get("reason")})
            else:
                write(id=key, error={"code": -32601, "message": "Unsupported request"})
        elif key == "init":
            write(method="initialized")
            if resume:
                options["threadId"] = resume
            action = "fork" if fork else "resume" if resume else "start"
            write(id="thread", method="thread/" + action, params=options)
        elif key == "thread":
            session = d["result"]["thread"]["id"]
            if actual := d["result"].get("model"):
                options["model"] = actual
            yield {"type": "thread.started", "thread_id": session}
            write(id="turn", method="turn/start", params={"threadId": session, "input": [
                {"type": "text", "text": text}, *({"type": "localImage", "path": a} for a in pictures)]})
        elif params.get("threadId", session) != session:
            continue
        elif method == "item/fileChange/patchUpdated":
            changes[params["itemId"]] = params["changes"]
        elif method == "item/agentMessage/delta":
            yield {"t": "delta", "text": params["delta"]}
        elif method == "serverRequest/resolved":
            pending.pop(str(params["requestId"]), None)
            yield {"t": "resolved", "id": str(params["requestId"])}
        elif method in ("item/started", "item/completed"):
            item = params["item"]
            if (method == "item/completed" and item["type"] == "agentMessage"
                    and item.get("delivery") == "async" and item.get("questions")):
                # Async questions have no RPC request id. A steer wakes the sleeping turn.
                key = "question-" + item["id"]
                questions[key] = [q["title"] for q in item["questions"]]
                yield question(key, {"questions": [
                    {"question": q["title"], "options": [{"label": label} for label in q.get("options") or []]}
                    for q in item["questions"]]})
                continue
            if item["type"] == "fileChange":
                changes[item["id"]] = item["changes"]
            snake = lambda s: re.sub(r"[A-Z]", lambda m: "_" + m[0].lower(), s)
            yield {"type": method.replace("/", "."), "item": {**{snake(k): v for k, v in item.items()}, "type": snake(item["type"])}}
        elif method == "thread/tokenUsage/updated":
            tw = params["tokenUsage"]
            total = tw.get("total")
            if total and total == totals:
                continue
            totals = total
            u = tw["last"]
            for field, key in (("input_tokens", "inputTokens"), ("cached_input_tokens", "cachedInputTokens"),
                               ("cache_write_input_tokens", "cacheWriteInputTokens"), ("output_tokens", "outputTokens")):
                usage[field] = usage.get(field, 0) + u.get(key, 0)
            last_prompt = int(u.get("inputTokens", 0) or 0)
            if given := int(tw.get("modelContextWindow") or tw.get("model_context_window") or params.get("modelContextWindow") or 0):
                window = given
            prompt = usage.get("input_tokens", 0)
            cached = usage.get("cached_input_tokens", 0)
            write = usage.get("cache_write_input_tokens", 0)
            output = usage.get("output_tokens", 0)
            fresh = max(0, prompt - cached - write)
            model = options.get("model", "")
            from .local import hit_of, window_of
            yield {"t": "usage", "tokens": {
                "in": prompt, "input": fresh, "cache_write": write, "cached": cached, "cache_read": cached,
                "out": output, "output": output, "context": last_prompt,
                "hit": hit_of(cached, prompt), "window": window or window_of(model), "model": model, "by_model": {},
            }}
        elif method == "hook/completed":
            yield {"method": method, **params}
        elif method == "turn/completed":
            for words in [*waiting, *steering.values()]:
                yield {"t": "error", "text": "Run ended before steering was confirmed: " + words}
            turn = params["turn"]
            if turn["status"] == "completed":
                yield {"type": "turn.completed", "usage": usage, "context": last_prompt, "window": window,
                       "model": options.get("model", "")}
            else:
                yield {"type": "turn.failed", "error": turn.get("error") or turn["status"]}
            return
