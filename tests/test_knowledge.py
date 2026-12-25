"""The Knowledge views name real files, how agents load them, and the text waiting for a yes."""

import json
import time

from knowledge_factory.hub import PRODUCTION, Snapshot

from gyoza import knowledge


class _Kb:
    def __init__(self, latest, prod):
        self.latest, self.prod = latest, prod

    def pull(self, version=None):
        return self.prod if version == PRODUCTION else self.latest

    def version(self, tag):
        return self.prod.commit if tag == PRODUCTION else None


class _Store:
    def __init__(self, latest, prod):
        self._kb = _Kb(latest, prod)

    def kb(self, scope):
        return self._kb


def test_goals_and_standard_work_load_always_other_files_when_needed():
    assert knowledge.loads("person:p-abc", "goals.md") == {"agents": ["Claude Code", "Codex"], "when": "always"}
    assert knowledge.loads("org", "skills/standard-work/SKILL.md")["when"] == "always"
    assert knowledge.loads("person:p-abc", "skills/close/SKILL.md")["when"] == "needed"
    assert knowledge.loads("agent:p-abc-codex", "domain/billing.md") == {"agents": ["Codex"], "when": "needed"}
    assert knowledge.memory_loads("project:gyoza")["always"] == "preferences"


def test_file_length_counts_lines():
    assert knowledge._lines("") == 0
    assert knowledge._lines("one") == 1
    assert knowledge._lines("one\ntwo\n") == 2


def test_waiting_files_carry_live_text_and_waiting_text():
    store = _Store(Snapshot("new", {"goals.md": "after\n", "proposals/x.json": "{}"}),
                   Snapshot("old", {"goals.md": "before\n"}))
    assert knowledge.file_changes(store, "org", ["goals.md"]) == [
        {"path": "goals.md", "before": "before\n", "after": "after\n"}]


def test_learned_history_keeps_the_log_and_not_the_earlier_text(monkeypatch, tmp_path):
    home = tmp_path / ".knowledge-factory"
    home.mkdir()
    (home / "learned.jsonl").write_text(json.dumps({
        "at": time.time(), "kind": "saved", "scope": "person:p-abc", "item": "goals.md",
        "reason": "Keep answers short.", "evidence": ["abcd1234efgh"],
    }) + "\n")
    monkeypatch.setattr("knowledge_factory.config.HOME", home)
    monkeypatch.setattr(knowledge, "waiting", lambda: [])
    change = knowledge.curator()["changes"][0]
    assert change["item"] == "goals.md" and change["reason"] == "Keep answers short."
    assert change["before"] is None and change["after"] is None
    assert change["kept"] == ["at", "kind", "scope", "item", "reason", "evidence"]
