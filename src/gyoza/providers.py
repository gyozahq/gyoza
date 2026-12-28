"""Custom OpenAI-compatible model providers for Codex. Only names, URLs, model ids and the
environment variable that holds the key are stored. The key itself is never written."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

FILE = Path.home() / ".gyoza" / "providers.json"
RESERVED = {"openai", "ollama", "lmstudio", "amazon-bedrock", "amazon-bedrock-runtime", "gcp"}
ID = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
ENV = re.compile(r"^[A-Z_][A-Z0-9_]*$")
MODEL = re.compile(r"^[A-Za-z0-9._:/-]+$")


def _load() -> list[dict]:
    try:
        data = json.loads(FILE.read_text())
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as e:
        raise SystemExit(f"Could not read the providers file: {e}") from e
    items = data.get("providers") if isinstance(data, dict) else data
    return [p for p in items or [] if isinstance(p, dict) and p.get("id")]


def _save(items: list[dict]) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    clean = [{"id": p["id"], "name": p["name"], "base_url": p["base_url"], "env_key": p["env_key"],
              "models": list(p["models"])} for p in items]
    with tempfile.NamedTemporaryFile("w", dir=FILE.parent, prefix="providers-", suffix=".tmp", delete=False) as tmp:
        tmp.write(json.dumps({"providers": clean}, indent=1))
    os.replace(tmp.name, FILE)


def listed() -> list[dict]:
    """Saved providers, with no key values."""
    return _load()


def _id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", name.strip().lower()).strip("_")
    if slug and slug[0].isdigit():
        slug = f"p_{slug}"
    return slug


def add(name: str, base_url: str, env_key: str, *models: str) -> dict:
    """Saves one provider. A second add with the same name updates it and keeps its models."""
    pid, url, key = _id(name), base_url.strip().rstrip("/"), env_key.strip()
    ids = [m.strip() for m in models if m.strip()]
    if not ID.match(pid) or pid in RESERVED:
        raise SystemExit("Use a short provider name, not a built-in Codex provider.")
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise SystemExit("The base URL needs to start with http:// or https://.")
    if not ENV.match(key):
        raise SystemExit("Give the environment variable name that holds the key, such as PARTICLE_API_KEY.")
    if not ids:
        raise SystemExit("Give at least one model id.")
    if any(not MODEL.match(m) for m in ids):
        raise SystemExit("A model id can only use letters, numbers and . _ : / -")
    items = _load()
    found = next((p for p in items if p["id"] == pid), None)
    if found:
        found.update(name=name.strip(), base_url=url, env_key=key)
        found["models"] = list(dict.fromkeys([*found.get("models", []), *ids]))
    else:
        found = {"id": pid, "name": name.strip(), "base_url": url, "env_key": key, "models": ids}
        items.append(found)
    _save(items)
    return found


def remove(name: str) -> None:
    pid = _id(name) or name.strip()
    items = _load()
    kept = [p for p in items if p["id"] != pid]
    if len(kept) == len(items):
        raise SystemExit(f"No provider {name}.")
    _save(kept)


def resolve(model: str) -> tuple[dict, str] | None:
    """The provider and its model id for `provider/model` or `Codex on provider/model`.
    A plain model id is left to the agent's own plan."""
    raw = (model or "").strip()
    if raw.lower().startswith("codex on "):
        raw = raw[9:].strip()
    pid, _, mid = raw.partition("/")
    found = next((p for p in _load() if p["id"] == pid), None)
    if found and mid in found.get("models", []):
        return found, mid
    return None


def _toml(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def flags(provider: dict) -> list[str]:
    """Codex `-c` overrides that select this provider. The key stays in the environment."""
    pid = provider["id"]
    pairs = [("name", provider["name"]), ("base_url", provider["base_url"]),
             ("env_key", provider["env_key"]), ("wire_api", "responses")]
    out = []
    for key, value in pairs:
        out += ["-c", f"model_providers.{pid}.{key}={_toml(value)}"]
    return out + ["-c", f"model_provider={_toml(pid)}"]


def codex_models() -> list[dict]:
    """Picker entries: `Codex on provider/model`."""
    return [{"id": f"{p['id']}/{m}", "name": f"Codex on {p['id']}/{m}", "efforts": []}
            for p in _load() for m in p.get("models", [])]


def with_key(env: dict, model: str) -> dict:
    """Fills in the provider's key when the app did not inherit it: from the vault, else from the login shell."""
    from . import vault

    found = resolve(model)
    if not found:
        return env
    name = found[0]["env_key"]
    if env.get(name) or not ENV.match(name):
        return env
    if kept := vault.get(name):
        return {**env, name: kept}
    shell = os.environ.get("SHELL") or ("/bin/zsh" if sys.platform == "darwin" else "/bin/sh")
    try:
        value = subprocess.run([shell, "-lc", f'printf %s "${{{name}}}"'],
                               capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return env
    return {**env, name: value} if value else env
