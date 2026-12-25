import json

from knowledge_factory import importer

from gyoza import recurring, tickets

KEY = "sk-" + "a1" * 12


class Raven:
    """Stands in for raven-1: says yes to one question and points at the failed command."""
    sent: list = []

    def post(self, url, json, **_):
        self.sent.append(json)
        at = next(i for i, m in enumerate(json["state"]) if "(failed)" in m["content"])
        answers = {k: {"type": "noul", "noul": 0.9 if k == "missing" else 0.1, "evidence": [{"sources": [{"message": at}]}]}
                   for k in json["questions"]}
        return type("R", (), {"raise_for_status": lambda s: None, "json": lambda s: {"answers": answers}})()


def test_a_finished_run_is_read_counted_once_and_filed(tmp_path, monkeypatch):
    repo = tmp_path / "app"
    repo.mkdir()
    monkeypatch.setattr(importer, "ROOT", tmp_path / "claude")
    monkeypatch.setattr(tickets, "FILE", tmp_path / "tickets.json")
    monkeypatch.setattr(recurring, "FILE", tmp_path / "recurring.json")

    long = "x " * 5000  # longer than the chat view keeps

    def saved(session, error=f"No module named pytest {long}END-OF-ERROR", reply=f"{long}Done."):
        rows = [{"type": "user", "cwd": str(repo), "message": {"content": "run the tests"}},
                {"type": "assistant", "message": {"content": [
                    {"type": "tool_use", "id": "1", "name": "Bash", "input": {"command": f"API_KEY={KEY} pytest"}}]}},
                {"type": "user", "cwd": str(repo), "message": {"content": [
                    {"type": "tool_result", "tool_use_id": "1", "is_error": True, "content": error}]}}]
        if reply:
            rows.append({"type": "assistant", "message": {"content": [{"type": "text", "text": reply}]}})
        path = importer.ROOT / "app" / f"{session}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(json.dumps(r) for r in rows))
        return f"claude:{path}"

    raven, first, copy = Raven(), saved("first"), saved("copy")
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    assert not recurring.read(first, raven) and not raven.sent  # no key: nothing leaves
    monkeypatch.setenv("OPENROUTER_API_KEY", "test")
    assert not recurring.read(first, raven) and not raven.sent  # a key alone sends nothing
    recurring.switch(True)
    assert recurring.read(first, raven)
    assert not recurring.read(copy, raven)  # the same run, saved twice by an import
    assert len(raven.sent) == 1 and KEY not in json.dumps(raven.sent)

    [row] = recurring.view()["rows"]
    assert (row["key"], row["runs"], row["project"]) == ("missing", 1, str(repo))
    assert (row["examples"][0]["turn"], row["examples"][0]["step"]) == (0, 0)
    filed = recurring.file("missing", str(repo))
    assert recurring.file("missing", str(repo))["id"] == filed["id"] and len(tickets.all_tickets()) == 1
    assert "No module named pytest" in filed["body"] and recurring.view()["rows"][0]["filed"] == filed["id"]
    sent = [m["content"] for m in raven.sent[0]["state"]]
    assert sent[-2].endswith("END-OF-ERROR") and sent[-1].endswith("Done.")

    # Two runs that start the same way and only called tools are two runs.
    assert all(recurring.read(saved(s, error=f"failed {s}", reply=""), raven) for s in ("stopped-a", "stopped-b"))
    assert recurring.view()["rows"][0]["runs"] == 3
