"""End-to-end smoke test of the API layer with a mocked NVIDIA stream.

Run from the backend/ directory:  python tests/test_api.py
(no NVIDIA_API_KEY needed — the upstream client is monkeypatched)
"""
import json
import os
import sys
import time
from types import SimpleNamespace

os.environ.setdefault("REQUIRE_AUTH", "0")
os.environ["SESSION_SECRET"] = "test-secret-" + "x" * 32

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx  # noqa: E402
import openai  # noqa: E402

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
    "mode": "copilot",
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
            content="iris = load_iris()\nprint(iris.data)\nfrom sklearn.datasets import load_iris"
        ))]
    ))))
r = client.post("/api/complete", json={"language": "python", "prefix": "# Load dataset\n", "mode": "copilot"})
check(
    "hoists late python import before usage",
    r.json().get("completion", "")== "from sklearn.datasets import load_iris\niris = load_iris()\nprint(iris.data)",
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
    "mode": "copilot",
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
    "mode": "copilot",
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
    "mode": "copilot",
    "prefix": "def solve(nums):\n",
})
check(
    "block scope keeps valid multiline and trims incomplete trailing line",
    r.json().get("completion") == "    total = sum(nums)\n    return total",
    repr(r.json()),
)
check("has non-empty completion model", isinstance(backend.COMPLETION_MODEL, str) and bool(backend.COMPLETION_MODEL))

# 13. REQUIRE_AUTH enforcement, env flag parsing, and session lifecycle
orig_require_auth = backend.REQUIRE_AUTH
orig_google_id = backend.GOOGLE_CLIENT_ID
orig_allowed_emails = set(backend.ALLOWED_EMAILS)
orig_frontend_url = backend.FRONTEND_URL
orig_verify_fn = backend.id_token.verify_oauth2_token
orig_get_client = backend.get_client
orig_get_groq_client = backend.get_groq_client
orig_groq_key = os.environ.get("GROQ_API_KEY")
try:
    os.environ["__TEST_FLAG"] = "true"
    check("_env_flag parses 'true'", backend._env_flag("__TEST_FLAG", "0") is True)
    os.environ.pop("__TEST_FLAG", None)

    backend.REQUIRE_AUTH = True
    r = client.post("/api/chat", json={"messages": [{"role": "user", "content": "hi"}]})
    check("auth blocks unauthenticated /api/chat → 401", r.status_code == 401)
    r = client.post("/api/complete", json={"language": "python", "prefix": "def f():\n"})
    check("auth blocks unauthenticated /api/complete → 401", r.status_code == 401)
    r = client.get("/github/repo?name=demo")
    check("auth blocks unauthenticated /github/repo → 401", r.status_code == 401)

    backend.GOOGLE_CLIENT_ID = "test-client-id"
    backend.ALLOWED_EMAILS = {"student@mnu.edu.eg"}
    backend.FRONTEND_URL = "https://frontend.example"

    cfg = client.get("/api/auth/config").json()
    nonce = cfg.get("google_nonce", "")
    check("auth config issues nonce", bool(nonce) and cfg.get("github_private_supported") is False)

    # Google callback rejects missing form g_csrf_token and mismatched cookie CSRF
    r = client.post(
        "/api/auth/google/callback",
        data={"credential": "fake.jwt", "g_csrf_token": ""},
        follow_redirects=False,
    )
    check("google callback rejects missing form g_csrf_token", r.status_code == 303 and "auth_error=" in r.headers.get("location", ""))

    r_mismatch = client.post(
        "/api/auth/google/callback",
        data={"credential": "fake.jwt", "g_csrf_token": "tok-a"},
        cookies={"g_csrf_token": "tok-b"},
        follow_redirects=False,
    )
    check("google callback rejects mismatched CSRF cookie", r_mismatch.status_code == 303 and "auth_error=" in r_mismatch.headers.get("location", ""))

    # Cross-origin Google callback (no cookie, valid form g_csrf_token + valid nonce in JWT) succeeds
    cb_nonce = client.get("/api/auth/config").json().get("google_nonce", "")
    backend.id_token.verify_oauth2_token = lambda tok, req, aud: {
        "aud": aud,
        "iss": "https://accounts.google.com",
        "email": "student@mnu.edu.eg",
        "email_verified": True,
        "name": "Student",
        "nonce": cb_nonce,
    }
    r_cb = client.post(
        "/api/auth/google/callback",
        data={"credential": "valid.jwt", "g_csrf_token": "tok-form"},
        follow_redirects=False,
    )
    check("google callback allows cross-origin redirect with valid nonce", r_cb.status_code == 303 and "#auth=" in r_cb.headers.get("location", ""))

    # Cryptographic verification mock with valid nonce & allowlisted email
    backend.id_token.verify_oauth2_token = lambda tok, req, aud: {
        "aud": aud,
        "iss": "https://accounts.google.com",
        "email": "student@mnu.edu.eg",
        "email_verified": True,
        "name": "Student",
        "nonce": nonce,
    }
    r = client.post("/api/auth/google", json={"credential": "valid.jwt", "nonce": nonce})
    check("google login issues session", r.status_code == 200 and bool(r.json().get("session")))
    sid = r.json().get("session", "")

    # Replaying the same nonce must fail
    r_replay = client.post("/api/auth/google", json={"credential": "valid.jwt", "nonce": nonce})
    check("google login rejects replayed nonce", r_replay.status_code == 401)

    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {sid}"})
    check("/api/auth/me returns email", me.status_code == 200 and me.json().get("email") == "student@mnu.edu.eg")

    # Authenticated /api/complete works & error does not leak raw exception details
    def boom_create(**kwargs):
        raise RuntimeError("secret-internal-upstream-url")

    backend.get_client = lambda: SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=boom_create)))
    r_err = client.post(
        "/api/complete",
        json={"language": "python", "prefix": "def f():\n"},
        headers={"Authorization": f"Bearer {sid}"},
    )
    check("complete hides internal error details", r_err.status_code == 502 and "secret-internal-upstream-url" not in r_err.text)

    # Logout invalidates session
    client.post("/api/auth/logout", headers={"Authorization": f"Bearer {sid}"})
    me_after = client.get("/api/auth/me", headers={"Authorization": f"Bearer {sid}"})
    check("logout revokes session", me_after.status_code == 401)

    # Sessions are signed: they survive a restart, and cannot be changed or forged
    sid = backend._create_app_session("student@mnu.edu.eg", "Student")
    auth = {"Authorization": f"Bearer {sid}"}
    backend._gh_sessions.clear()
    backend._spent_tokens.clear()  # what a restart does to the server's memory
    check("session survives a restart", client.get("/api/auth/me", headers=auth).status_code == 200)
    body, _, signature = sid.partition(".")
    forged = backend._b64(json.dumps({"email": "student@mnu.edu.eg", "exp": time.time() + 99, "id": "x"}).encode())
    for label, token in (("changed", f"{forged}.{signature}"), ("unsigned", forged), ("other type", backend._make_token("nonce", 60, email="student@mnu.edu.eg", name=""))):
        r = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
        check(f"{label} session token is refused", r.status_code == 401)
    r = client.get("/api/auth/me", headers={"Authorization": "Bearer " + backend._make_token("session", -1, email="student@mnu.edu.eg", name="")})
    check("expired session is refused", r.status_code == 401)
    backend.ALLOWED_EMAILS = {"someone@else"}
    check("taking an email off the list ends its session", client.get("/api/auth/me", headers=auth).status_code == 401)
    backend.ALLOWED_EMAILS = {"student@mnu.edu.eg"}

    # A Google token without our one-time code is refused on both routes
    claims = {"iss": "https://accounts.google.com", "email": "student@mnu.edu.eg", "email_verified": True}
    backend.id_token.verify_oauth2_token = lambda tok, req, aud: claims
    check("google token without nonce refused", client.post("/api/auth/google", json={"credential": "t"}).status_code == 401)
    r = client.post("/api/auth/google/callback", data={"credential": "t", "g_csrf_token": "x"}, follow_redirects=False)
    check("google callback without nonce refused", "auth_error=" in r.headers["location"])

    # Other people asking for login codes cannot cancel yours, and it comes back with the session
    mine = client.get("/api/auth/config").json()["google_nonce"]
    for _ in range(backend.MAX_STORE_ENTRIES + 10):
        backend.auth_config()
    claims["nonce"] = mine
    r = client.post("/api/auth/google/callback", data={"credential": "t", "g_csrf_token": "x"}, follow_redirects=False)
    check("login code survives a flood and is returned", r.headers["location"].endswith("&nonce=" + mine) and "#auth=" in r.headers["location"])

    # GitHub login is tied to the browser that started it
    orig_gh = (backend.GITHUB_CLIENT_ID, backend.GITHUB_CLIENT_SECRET)
    backend.GITHUB_CLIENT_ID = backend.GITHUB_CLIENT_SECRET = "gh"
    r = client.get("/auth/github/login", follow_redirects=False)
    check("github login needs a browser code", "gh_error=" in r.headers["location"])
    r = client.get("/auth/github/login?client=" + "a" * 24, follow_redirects=False)
    state = r.headers["location"].split("state=")[1]
    check("github state carries the browser code", backend._read_token("gh-state", state)["client"] == "a" * 24)
    r = client.get("/auth/github/callback?code=c&state=made-up", follow_redirects=False)
    check("github callback refuses a made-up state", "gh_error=" in r.headers["location"])
    backend.GITHUB_CLIENT_ID, backend.GITHUB_CLIENT_SECRET = orig_gh

    # Long chats are shortened, not refused
    backend.REQUIRE_AUTH = False
    backend.get_client = lambda: SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=fake_create)))

    def sent(messages):
        captured.clear()
        r = client.post("/api/chat", json={"messages": messages})
        return r, [m for m in captured.get("messages", []) if m["role"] != "system"]

    r, msgs = sent([{"role": "user", "content": "hi"}, {"role": "assistant", "content": "a" * 12001}, {"role": "user", "content": "more"}])
    check("a long old answer is shortened", r.status_code == 200 and len(msgs) == 3 and msgs[1]["content"].endswith("[shortened]"))
    r, msgs = sent([{"role": "user" if i % 2 == 0 else "assistant", "content": f"{i}:" + "x" * 9000} for i in range(9)])
    check("a big chat keeps the newest messages",
          r.status_code == 200 and msgs[-1]["content"].startswith("8:") and msgs[0]["role"] == "user"
          and sum(len(m["content"]) for m in msgs) <= backend.MAX_TOTAL_CHAT_CHARS)
    r, msgs = sent([{"role": "user", "content": "x"}] * 201)
    check("201 messages are fine", r.status_code == 200 and len(msgs) == backend.HISTORY_LIMIT)
    r, _ = sent([{"role": "user", "content": "x" * 12001}])
    check("a too long new message gets a readable error", r.status_code == 400 and "too long" in r.json()["detail"])
    backend.get_client = lambda: SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=fake_complete_create)))
    r = client.post("/api/complete", json={"language": "python", "prefix": "x = 1\n" * 5000 + "def f(a, b):\n"})
    asked = complete_captured["messages"][-1]["content"]
    check("a long notebook gets a suggestion", r.status_code == 200 and r.json()["completion"] == "    return a + b", r.text)
    check("only the nearby code is sent to the model", len(asked) < 3300 and "def f(a, b):" in asked)

    # The student gets a useful message when the AI model fails
    def failing(kind, code):
        def create(**kwargs):
            raise kind("secret-detail", response=httpx.Response(code, request=httpx.Request("POST", "http://x")), body=None)
        return lambda: SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))

    for kind, code, want in ((openai.RateLimitError, 429, 429), (openai.NotFoundError, 404, 502)):
        backend.get_client = failing(kind, code)
        backend._model_busy_until.clear()
        r = client.post("/api/complete", json={"language": "python", "prefix": "x = "})
        check(f"model error {code} is explained", r.status_code == want and "AI model" in r.json()["detail"] and "secret" not in r.text)

    # A busy model rests, and another one answers instead
    os.environ["NVIDIA_API_KEY"] = os.environ["GROQ_API_KEY"] = "test"
    backend._model_busy_until.clear()
    asked_models = []

    def answering(**kwargs):
        asked_models.append(kwargs["model"])
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="len(nums)"))])

    def busy(**kwargs):
        asked_models.append("nvidia")
        raise openai.RateLimitError("busy", body=None, response=httpx.Response(
            429, headers={"retry-after": "30"}, request=httpx.Request("POST", "http://x")))

    backend.get_client = lambda: SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=busy)))
    backend.get_groq_client = lambda: SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=answering)))
    ask = {"language": "python", "prefix": "nums = [1]\nx = "}
    r = client.post("/api/complete", json=ask)
    check("another model answers when one is busy",
          r.json() == {"completion": "len(nums)", "model": "qwen/qwen3.8-27b"} and asked_models == ["nvidia", "qwen/qwen3.8-27b"], r.text)
    client.post("/api/complete", json=ask)
    check("the busy model is left alone for a while", asked_models[2:] == ["qwen/qwen3.8-27b"], str(asked_models))
    backend._model_busy_until["default"] = time.time() - 1
    client.post("/api/complete", json=ask)
    check("and tried again later", asked_models[3] == "nvidia", str(asked_models))
    r = client.post("/api/complete", json={**ask, "avoid": ["len(nums)"]})
    check("an answer already seen is not repeated", r.json()["completion"] == "", r.text)
    backend._model_busy_until.clear()
    backend.get_groq_client = orig_get_groq_client
    os.environ.pop("NVIDIA_API_KEY")
    os.environ.pop("GROQ_API_KEY")

    # 14. Completion model switcher (NVIDIA default vs Groq models + validation)
    r_bad_model = client.post("/api/complete", json={"language": "python", "prefix": "def f():\n", "model": "evil/model"})
    check("complete rejects unsupported model → 400", r_bad_model.status_code == 400)

    os.environ.pop("GROQ_API_KEY", None)
    backend._groq_client = None
    r_no_groq = client.post("/api/complete", json={"language": "python", "prefix": "def f():\n", "model": "qwen/qwen3.8-27b"})
    check("missing GROQ_API_KEY → 500 mentioning GROQ_API_KEY", r_no_groq.status_code == 500 and "GROQ_API_KEY" in r_no_groq.text)

    groq_captured = {}

    def fake_groq_create(**kwargs):
        groq_captured.clear()
        groq_captured.update(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="    return 1"))])

    backend.get_groq_client = lambda: SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=fake_groq_create)))

    r_qwen = client.post("/api/complete", json={"language": "python", "prefix": "def f():\n", "model": "qwen/qwen3.8-27b"})
    check(
        "groq qwen3.8-27b routes to groq with reasoning_effort=none and <=4 stops",
        r_qwen.status_code == 200
        and r_qwen.json().get("completion") == "    return 1"
        and groq_captured.get("model") == "qwen/qwen3.8-27b"
        and groq_captured.get("reasoning_effort") == "none"
        and len(groq_captured.get("stop", [])) <= 4
        and "extra_body" not in groq_captured,
        repr(groq_captured),
    )

    check("groq token limit follows the scope", groq_captured.get("max_completion_tokens") == 48)
    r_oss = client.post("/api/complete", json={"language": "python", "prefix": "# next line\n", "model": "openai/gpt-oss-20b"})
    check(
        "groq gpt-oss-20b uses reasoning_effort=low and <=4 stops",
        r_oss.status_code == 200
        and groq_captured.get("model") == "openai/gpt-oss-20b"
        and groq_captured.get("reasoning_effort") == "low"
        and groq_captured.get("max_completion_tokens") == 512
        and len(groq_captured.get("stop", [])) <= 4,
        repr(groq_captured),
    )

    r_oss120 = client.post("/api/complete", json={"language": "python", "prefix": "def g():\n", "model": "openai/gpt-oss-120b"})
    check("groq gpt-oss-120b accepted", r_oss120.status_code == 200 and groq_captured.get("model") == "openai/gpt-oss-120b")
finally:
    backend.REQUIRE_AUTH = orig_require_auth
    backend.GOOGLE_CLIENT_ID = orig_google_id
    backend.ALLOWED_EMAILS = orig_allowed_emails
    backend.FRONTEND_URL = orig_frontend_url
    backend.id_token.verify_oauth2_token = orig_verify_fn
    backend.get_client = orig_get_client
    backend.get_groq_client = orig_get_groq_client
    if orig_groq_key is None:
        os.environ.pop("GROQ_API_KEY", None)
    else:
        os.environ["GROQ_API_KEY"] = orig_groq_key

print()
failed = sum(1 for x in results if not x)
print(f"{len(results) - failed}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
