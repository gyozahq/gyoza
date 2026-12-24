"""Text size: shortcuts, the Settings control, persistence, and scaling of chat, code and diffs."""

import json
import subprocess
from pathlib import Path

UI = Path(__file__).resolve().parents[1] / "app" / "ui"


def _run(body, store):
    script = f"""
      const fs = require("fs");
      const vm = require("vm");
      const src = fs.readFileSync("app/ui/app.js", "utf8");
      const start = src.indexOf("const TEXT_STEPS");
      const end = src.indexOf("const data = {{}}");
      const store = {json.dumps(store)};
      global.localStorage = {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
      }};
      global.document = {{
        documentElement: {{ style: {{ setProperty(k, v) {{ this[k] = v; }} }}, dataset: {{}} }},
        querySelector: () => null,
      }};
      global.window = global;
      vm.runInThisContext(src.slice(start, end) + {json.dumps(body)});
    """
    return json.loads(subprocess.check_output(["node", "-e", script], text=True))


def test_text_size_steps_clamp_and_reset():
    got = _run(r"""
      const seen = [textSizeNow];
      bumpTextSize(1); seen.push(textSizeNow);
      bumpTextSize(1); bumpTextSize(1); bumpTextSize(1); seen.push(textSizeNow);
      bumpTextSize(1); seen.push(textSizeNow);
      setTextSize(100); bumpTextSize(-1); seen.push(textSizeNow);
      bumpTextSize(-1); seen.push(textSizeNow);
      setTextSize(TEXT_DEFAULT); seen.push(textSizeNow, store.textSize, document.documentElement.style["--ts"]);
      console.log(JSON.stringify(seen));
    """, {"textSize": "100"})
    assert got == [100, 115, 150, 150, 85, 85, 100, "100", "1"]


def test_saved_text_size_is_read_back_on_the_next_launch():
    got = _run(r"""
      console.log(JSON.stringify([textSizeNow, document.documentElement.style["--ts"], document.documentElement.dataset.ts]));
    """, {"textSize": "150"})
    assert got == [150, "1.5", "150"]


def test_settings_general_has_a_live_text_size_control():
    js = (UI / "settings.js").read_text()
    assert 'row("Text size"' in js
    assert 'select("text-size"' in js
    assert "Coming soon" not in js.split('row("Text size"')[1].split("])")[0]
    assert 's.dataset.set === "text-size"' in js


def test_chat_code_and_diffs_scale_with_text_size():
    css = (UI / "style.css").read_text()
    assert "--ts: 1" in css
    for needle in [".md {", ".md pre {", ".md code {", ".diff {", ".tb pre {", "code {"]:
        line = next(l for l in css.splitlines() if l.startswith(needle))
        assert "var(--ts)" in line, needle
    assert "#nav .strip" in css and "height: calc(32px * var(--ts))" in css
