"""Budgets: a ceiling in tokens or list-price dollars that a person sets on one ticket or one agent.
Reaching it stops the run and leaves a note for Needs you. Nothing has a budget unless the person sets one,
so their own threads are never held."""

from __future__ import annotations

import json
import time

REACHED = "Your check: Budget reached:"  # a held note, so a lead leaves the ticket for the person


def parse(tokens: str = "", usd: str = "") -> dict:
    """A budget from what the person typed; empty or 0 clears that part."""
    out = {}
    try:
        if tokens and int(float(tokens)) > 0:
            out["tokens"] = int(float(tokens))
        if usd and float(usd) > 0:
            out["usd"] = round(float(usd), 2)
    except ValueError:
        raise ValueError("A budget is a number of tokens or dollars")
    return out


def over(budget: dict | None, spent: dict) -> str:
    """The note when `spent` has reached `budget`, else empty."""
    if not budget:
        return ""
    if budget.get("tokens") and spent.get("tokens", 0) >= budget["tokens"]:
        return f"{REACHED} {_k(spent['tokens'])} of {_k(budget['tokens'])} tokens. Raise or clear it to go on."
    if budget.get("usd") and spent.get("usd", 0) >= budget["usd"]:
        return f"{REACHED} ${spent['usd']:.2f} of ${budget['usd']:.2f}. Raise or clear it to go on."
    return ""


def _k(n: int) -> str:
    return f"{n / 1e6:.3g}M" if n >= 1e6 else f"{n / 1e3:.3g}k" if n >= 1e3 else str(n)


def ticket_spent(t: dict, live: dict | None = None) -> dict:
    """What a ticket's runs used, plus the running reply's tokens so far."""
    runs = [*(t.get("runs") or []), *([live] if live else [])]
    return {"tokens": sum(r.get("in", 0) + r.get("out", 0) for r in runs),
            "usd": round(sum(r.get("usd") or 0 for r in runs), 4)}


def agent_spent(name: str, since: float = 0) -> dict:
    """What an agent's calls used since its budget was set, from its usage.jsonl."""
    from . import agents
    from .chat import reply_cost

    tokens, usd = 0, 0.0
    try:
        lines = (agents.root() / name / "usage.jsonl").read_text().splitlines()
    except OSError:
        lines = []
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if row.get("at", 0) < since:
            continue
        u = row.get("usage") or {}
        tokens += sum(int(u.get(k, 0) or 0) for k in ("input_tokens", "cache_creation_input_tokens",
                                                       "cache_read_input_tokens", "output_tokens"))
        usd += reply_cost(row.get("model", ""), u) or 0
    return {"tokens": tokens, "usd": round(usd, 4)}


def agent_over(cfg: dict) -> str:
    b = cfg.get("budget")
    return over(b, agent_spent(cfg["name"], b.get("from", 0))) if b else ""


def set_ticket(tid: str, tokens: str = "", usd: str = "") -> dict:
    from . import tickets

    b = parse(tokens, usd)
    with tickets._change() as d:
        t = tickets._find(d, tid)
        if b:
            t["budget"] = b
        else:
            t.pop("budget", None)
        if t.get("note", "").startswith(REACHED) and not over(b, ticket_spent(t)):
            t["note"] = ""
        t["updated"] = time.time()
    return {**t, "spent": ticket_spent(t)}


def set_agent(name: str, tokens: str = "", usd: str = "") -> dict:
    """Sets or clears an agent's budget. It counts from when it was first set; raising it keeps that start.
    An agent the budget paused goes on once the new one leaves room."""
    from . import agents

    cfg = agents.load(name)
    b = parse(tokens, usd)
    if b:
        b["from"] = (cfg.get("budget") or {}).get("from") or time.time()
    held = (cfg.get("error") or "").startswith(REACHED)
    left = held and not (b and over(b, agent_spent(name, b["from"])))
    cfg = agents.update(name, budget=b or None, **({"paused": False, "error": ""} if left else {}))
    return {"name": name, "budget": cfg.get("budget"), "spent": agent_spent(name, (b or {}).get("from", 0))}
