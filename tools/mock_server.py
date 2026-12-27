"""Mock backend for trying CodeMentor WITHOUT an NVIDIA API key.

Serves the frontend/ folder (no sign-in needed) and pretends to be /api/chat: it streams a canned
reasoning + answer through the REAL CodeFenceFilter, so you can see exactly
how the no-code guard behaves (the canned answer deliberately contains a
fenced Python block — watch it get stripped and replaced by a note).

Run from the repo root:   python tools/mock_server.py
Then open:                http://127.0.0.1:8077
"""
import asyncio
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import RedirectResponse, StreamingResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

from guard import CodeFenceFilter  # noqa: E402

PORT = int(os.getenv("PORT", "8077"))

REASONING = (
    "The user asks how to approach Two Sum. I must not write code — only coach. "
    "Plan: restate the problem, show the brute-force idea, then the complement "
    "trick with a hash map, name relevant built-ins like enumerate() and "
    "dict.get(), and end with a concrete next step. Describe everything in words."
)

CONTENT = (
    "Great question — let's build the thinking, not the code.\n\n"
    "## Restate the problem\n"
    "You have a list of numbers and a target. You need the *indices* of two "
    "entries that add up to the target. Notice what that implies: you're really "
    "searching for a **complement** — for each value `v`, the partner you need "
    "is `target - v`.\n\n"
    "## A thinking path that scales\n"
    "- Brute force: compare every pair. Correct, but O(n²) — fine as a baseline, "
    "and worth saying out loud in an interview.\n"
    "- Better: walk the list once, keeping a *value → index* dictionary of what "
    "you've seen. Before recording each value, ask: *have I already seen its "
    "complement?*\n"
    "- Built-ins worth knowing here: `enumerate()` (gives you index and value "
    "together), `dict.get()` (look up the complement with a safe default), and a "
    "plain `dict` as your seen-map.\n\n"
    "```python\n"
    "# this block is here to prove the server-side filter strips it\n"
    "def two_sum(nums, target):\n"
    "    seen = {}\n"
    "    for i, v in enumerate(nums):\n"
    "        if seen.get(target - v) is not None:\n"
    "            return [seen[target - v], i]\n"
    "        seen[v] = i\n"
    "```\n\n"
    "## Edge cases to reason about\n"
    "- The same value used twice (e.g. `3 + 3 = 6`) — the order of *check first, "
    "then record* matters.\n"
    "- Duplicates, negatives, and the no-answer case: decide what to return.\n\n"
    "**Your next step:** trace it by hand on `[2, 7, 11, 15]` with target `9` — "
    "write down what the seen-map holds after each step. Tell me what you get "
    "and we'll check your reasoning."
)

app = FastAPI()


@app.middleware("http")
async def same_headers_as_vercel(request: Request, call_next):
    # The Python lab needs these two for input() to work while a program runs.
    response = await call_next(request)
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    return response


@app.middleware("http")
async def use_this_server(request: Request, call_next):
    # Without ?api=... the page would talk to the hosted backend instead.
    if request.url.path == "/" and "api" not in request.query_params:
        return RedirectResponse("/?api=/")
    return await call_next(request)


@app.get("/api/auth/config")
def auth_config():
    return {
        "google_client_id": "", "google_nonce": "", "require_auth": False,
        "github_configured": False, "github_private_supported": False, "groq_configured": False,
        "completion_models": [{"id": "default", "provider": "nvidia", "label": "Demo (fixed answer)"}],
    }


@app.post("/api/complete")
async def complete(request: Request):
    last_line = (await request.json())["prefix"].split("\n")[-1]
    return {"completion": "" if last_line.strip() else "print('demo suggestion')"}


def sse(obj):
    return "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"


@app.post("/api/chat")
async def chat(_: Request):
    async def gen():
        rg, cg = CodeFenceFilter(), CodeFenceFilter()
        for word in REASONING.split(" "):
            out = rg.feed(word + " ")
            if out:
                yield sse({"type": "reasoning", "text": out})
                await asyncio.sleep(0.01)
        tail = rg.flush()  # reasoning may end without a newline — emit it now
        if tail:
            yield sse({"type": "reasoning", "text": tail})
        step = 16
        for i in range(0, len(CONTENT), step):
            out = cg.feed(CONTENT[i:i + step])
            if out:
                yield sse({"type": "content", "text": out})
                await asyncio.sleep(0.02)
        tail = cg.flush()
        if tail:
            yield sse({"type": "content", "text": tail})
        yield sse({"type": "done"})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


app.mount("/", StaticFiles(directory=os.path.join(ROOT, "frontend"), html=True), name="ui")

if __name__ == "__main__":
    import uvicorn

    print(f"Mock CodeMentor on http://127.0.0.1:{PORT}  (Ctrl+C to stop)")
    uvicorn.run(app, host="127.0.0.1", port=PORT)
