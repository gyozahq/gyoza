"""Gives the whole suite an empty home folder, so no test reads or writes the person's own files.
Set here, not in a fixture, because the modules work out their paths when they are imported."""

import os
import tempfile

_home = tempfile.TemporaryDirectory(prefix="gyoza-tests-")
os.environ["HOME"] = _home.name
for name in list(os.environ):  # settings that could point back at the person's own files
    if name.startswith(("KF_", "GYOZA_")) or name in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", "OPENROUTER_API_KEY"):
        del os.environ[name]
