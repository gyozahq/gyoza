"""Custom Codex providers keep only the environment variable name, and a run passes Codex's own flags."""

import json

from gyoza import chat, cli, providers, web


def test_saving_a_provider_stores_the_env_var_name_never_the_key(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "FILE", tmp_path / "providers.json")
    monkeypatch.setenv("PARTICLE_API_KEY", "secret-particle-key")
    saved = providers.add("Particle", "https://api.particle.example/v1", "PARTICLE_API_KEY", "particle-1")
    text = (tmp_path / "providers.json").read_text()
    assert saved["env_key"] == "PARTICLE_API_KEY" and "secret-particle-key" not in text
    assert json.loads(text) == {"providers": [{"id": "particle", "name": "Particle",
        "base_url": "https://api.particle.example/v1", "env_key": "PARTICLE_API_KEY", "models": ["particle-1"]}]}
    assert providers.listed()[0]["models"] == ["particle-1"]
    assert cli.main(["view", "providers"]) == 0
    assert web.allowed(["view", "providers"]) and web.allowed(["provider", "remove", "particle"])


def test_a_custom_model_builds_the_codex_provider_flags(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "FILE", tmp_path / "providers.json")
    providers.add("Particle", "https://api.particle.example/v1", "PARTICLE_API_KEY", "particle-1")
    cmd = chat.command("codex", str(tmp_path), "Hi", model="Codex on particle/particle-1")
    joined = " ".join(cmd)
    assert cmd[cmd.index("-m") + 1] == "particle-1"
    assert 'model_providers.particle.base_url="https://api.particle.example/v1"' in cmd
    assert 'model_providers.particle.env_key="PARTICLE_API_KEY"' in cmd
    assert 'model_providers.particle.wire_api="responses"' in cmd
    assert 'model_provider="particle"' in cmd
    assert "secret" not in joined and "PARTICLE_API_KEY=" not in joined
    # A provider may list the same id as Codex's own model; only provider/model selects it.
    providers.add("Particle", "https://api.particle.example/v1", "PARTICLE_API_KEY", "gpt-5", "openai/gpt-5")
    slashed = chat.command("codex", str(tmp_path), "Hi", model="particle/openai/gpt-5")
    assert slashed[slashed.index("-m") + 1] == "openai/gpt-5" and 'model_provider="particle"' in slashed
    plain = chat.command("codex", str(tmp_path), "Hi", model="gpt-5")
    assert "-m" in plain and plain[plain.index("-m") + 1] == "gpt-5"
    assert not any(x.startswith("model_provider") for x in plain)
