"""Human labels for CLI models. The original ID is always used for launch."""

import re


def model_name(mid: str, display: str = "", *, default: bool = False) -> str:
    name = (display or "").strip()
    if not re.search(r"\d", name) or name.lower().startswith("default") or name.lower() == mid.lower():
        name = re.sub(r"-\d{4,8}$", "", mid)
        name = re.sub(r"(?<=\d)p(?=\d)", ".", name)
        name = re.sub(r"-v(\d)(\d)(?=-|$)", r"-v\1.\2", name)
        name = re.sub(r"(?<=\d)-(?=\d)", ".", name).replace("-", " ").title()
        name = re.sub(r"^(Glm|Aws)\b", lambda m: m[0].upper(), name)
        name = name.replace("Deepseek ", "DeepSeek ")
    if mid.startswith("claude-") and not name.lower().startswith("claude "):
        name = "Claude " + name
    name = re.sub(r"^gpt[ -](?=\d)", "GPT-", name, flags=re.I)
    name = re.sub(r"(?<!GPT)-", " ", name)
    return ("Default · " if default else "") + name
