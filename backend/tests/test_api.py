"""End-to-end smoke test of the API layer with a mocked NVIDIA stream.

Run from the backend/ directory:  python tests/test_api.py
(no NVIDIA_API_KEY needed — the upstream client is monkeypatched)
"""
import json
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import main as backend  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(backend.app)

results = []


def check(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + ((" — " + extra) if (extra and not cond) else ""))
    results.append(cond)


# 1. Health endpoint works without any key
r = client.get("/api/health")
check("health 200", r.status_code == 200, str(r.status_code))
check("health reports key missing", r.json()["api_key_set"] is False)

# 2. Missing key → clear 500 before any streaming
os.environ.pop("NVIDIA_API_KEY", None)
backend._client = None
r = client.post("/api/chat", json={"messages": [{"role": "user", "content": "hi"}]})
check("missing key → 500", r.status_code == 500)
check("message mentions NVIDIA_API_KEY", "NVIDIA_API_KEY" in r.json().get("detail", ""))

# 3. Mocked upstream stream → full SSE pipeline, code stripped
captured = {}
FAKE = [
    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(
        content=None, reasoning_content="User wants dedup. I will coach, not code. "))]),
    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(
        content=None, reasoning_content="Plan: state the goal, name built-ins. "))]),
    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(
        content="Use `set` for membership tests and `dict.fromkeys()` to keep order.\n\n",
        reasoning_content=None))]),
    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(
        content="```python\nprint('must be stripped')\n```\n\n", reasoning_content=None))]),
    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(
        content="Then explain *why* it works in one sentence.", reasoning_content=None))]),
    SimpleNamespace(choices=[]),  # heartbeat-style empty chunk
]


def fake_create(**kwargs):
    captured.update(kwargs)
    return iter(FAKE)


backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=fake_create)))

events = []
with client.stream("POST", "/api/chat", json={"messages": [
        {"role": "user", "content": "how do I dedupe a list?"},
        {"role": "assistant", "content": "talk me through sets"},
        {"role": "user", "content": "yes please"},
]}) as r:
    check("chat 200", r.status_code == 200)
    check("SSE content type", r.headers["content-type"].startswith("text/event-stream"))
    for line in r.iter_lines():
        if line.startswith("data: "):
            events.append(json.loads(line[6:]))

content = "".join(e["text"] for e in events if e["type"] == "content")
reasoning = "".join(e["text"] for e in events if e["type"] == "reasoning")

check("reasoning streamed", reasoning.startswith("User wants dedup"), repr(reasoning[:40]))
check("content streamed", "dict.fromkeys()" in content and "why" in content)
check("fenced code stripped", "```" not in content and "must be stripped" not in content)
check("placeholder injected", "removed a code block" in content)
check("inline code kept", "`set`" in content)
check("done last", bool(events) and events[-1]["type"] == "done")

# 4. Upstream request shape: system prompt first, params match the user's snippet
msgs = captured.get("messages", [])
check("system prompt prepended",
      bool(msgs) and msgs[0]["role"] == "system" and "NEVER WRITE CODE" in msgs[0]["content"])
check("history passed through",
      len(msgs) == 4 and msgs[-1]["content"] == "yes please")
check("model id", captured.get("model") == backend.MODEL)
check("streaming on", captured.get("stream") is True)
check("thinking enabled",
      captured.get("extra_body", {}).get("chat_template_kwargs", {}).get("enable_thinking") is True)

# 5. Empty messages → 400
r = client.post("/api/chat", json={"messages": []})
check("empty messages → 400", r.status_code == 400)

# 6. Inline completion endpoint (/api/complete)
r = client.post("/api/complete", json={"language": "python", "prefix": "   "})
check("complete empty prefix → empty", r.status_code == 200 and r.json()["completion"] == "")

complete_captured = {}


def fake_complete_create(**kwargs):
    complete_captured.update(kwargs)
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="```python\n    return a + b\n```"))]
    )


backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=fake_complete_create)))

r = client.post("/api/complete", json={
    "language": "python",
    "prefix": "def add(a, b):\n",
    "suffix": "",
    "cell_code": "def add(a, b):\n",
})
check("complete 200", r.status_code == 200)
check("complete preserves indent & strips fences", r.json().get("completion") == "    return a + b", repr(r.json()))
check("complete disables thinking", complete_captured.get("extra_body", {}).get("chat_template_kwargs", {}).get("enable_thinking") is False)

# 7. Overlap trimming: echoed "im" -> "import math" becomes "port math"
backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **kw: SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="import math"))]
    ))))
r = client.post("/api/complete", json={"language": "python", "prefix": "im"})
check("complete trims echoed token 'im'", r.json().get("completion") == "port math", repr(r.json()))

r = client.post("/api/complete", json={"language": "python", "prefix": "  import "})
check("complete trims echoed line 'import '", r.json().get("completion") == "math", repr(r.json()))

# 8. Mid-line single-line stop + newline truncation, suffix overlap, and late import hoisting
midline_captured = {}


def fake_midline(**kwargs):
    midline_captured.update(kwargs)
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="a + b)\nprint('extra line')"))]
    )


backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=fake_midline)))
r = client.post("/api/complete", json={"language": "python", "prefix": "print(", "suffix": ")\n"})
check("midline uses newline stop", "\n" in midline_captured.get("stop", []))
check("midline truncates extra lines & trims suffix", r.json().get("completion") == "a + b", repr(r.json()))

backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **kw: SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(
            content="iris = load_iris()\nX_train = train_test_split(X)\nfrom sklearn.model_selection import train_test_split"
        ))]
    ))))
r = client.post("/api/complete", json={"language": "python", "prefix": "# Load dataset\n"})
check(
    "hoists late python import before usage",
    r.json().get("completion", "").startswith("from sklearn.model_selection import train_test_split\niris = load_iris()"),
    repr(r.json()),
)

# 9. Custom mode & instructions adjust system prompt + single-line constraint
rules_captured = {}


def fake_rules(**kwargs):
    rules_captured.update(kwargs)
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="len(x)\nprint('line2')"))]
    )


backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=fake_rules)))
r = client.post("/api/complete", json={
    "language": "python",
    "prefix": "# count items\n",
    "mode": "coach",
    "instructions": "Only hint built-ins.",
})
sys_msg = rules_captured.get("messages", [{}])[0].get("content", "")
check("custom instructions included in system prompt", "Only hint built-ins." in sys_msg)
check("coach mode enforces single-line stop & truncation", "\n" in rules_captured.get("stop", []) and r.json().get("completion") == "len(x)")

# 10. Top-level statement scope strips mid-file imports, duplicate splits, and caps to 1 statement
backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **kw: SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(
            content=(
                "from sklearn.linear_model import LogisticRegression\n"
                "y = np.random.randint(0, 2, 10)\n"
                "X_train, X_test, y_train, y_test = train_test_split(x, y, test_size=0.2)\n"
                "# Fit model\n"
                "model = LogisticRegression()"
            )
        ))]
    ))))
r = client.post("/api/complete", json={
    "language": "python",
    "prefix": "x = pd.DataFrame(np.random.rand(10, 4))\ntrain, test = train_test_split(x, test_size=0.2)\n",
})
check(
    "top-level statement strips midfile import & caps to 1 statement",
    r.json().get("completion") == "y = np.random.randint(0, 2, 10)",
    repr(r.json()),
)

# 11. stopAtSimilarLines drops duplicate split if generated first
backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **kw: SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(
            content="X_train, X_test = train_test_split(x, test_size=0.2)"
        ))]
    ))))
r = client.post("/api/complete", json={
    "language": "python",
    "prefix": "x = [1, 2, 3]\ntrain, test = train_test_split(x, test_size=0.2)\n",
})
check("stopAtSimilarLines blocks duplicate train_test_split", r.json().get("completion") == "", repr(r.json()))

# 12. Indented block allows multiline and trims cut-off unclosed brackets
backend.get_client = lambda: SimpleNamespace(
    chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **kw: SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(
            content="    total = sum(nums)\n    return total\n    broken = func("
        ))]
    ))))
r = client.post("/api/complete", json={
    "language": "python",
    "prefix": "def solve(nums):\n",
})
check(
    "block scope keeps valid multiline and trims incomplete trailing line",
    r.json().get("completion") == "    total = sum(nums)\n    return total",
    repr(r.json()),
)
check("keeps same default completion model", backend.COMPLETION_MODEL == "nvidia/nemotron-3.5-lightning-30b-a3b")

print()
failed = sum(1 for x in results if not x)
print(f"{len(results) - failed}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
