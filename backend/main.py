"""
CodeMentor API — FastAPI backend that streams NVIDIA NIM completions.

Design rules:
- The NVIDIA_API_KEY lives only here, in server-side env vars. The browser
  never sees it.
- Every conversation gets a strict system prompt: coach the thinking, name
  built-ins, never write code.
- The stream passes through CodeFenceFilter (see guard.py) so that even if the
  model ignores the prompt, fenced code never reaches the browser — for both
  the visible answer and the reasoning ("thinking") stream.

Client protocol (Server-Sent Events, one JSON object per `data:` frame):
    {"type": "reasoning", "text": "..."}   model thinking tokens (filtered)
    {"type": "content",   "text": "..."}   visible answer tokens (filtered)
    {"type": "error",     "message": "..."}
    {"type": "done"}
"""

import json
import os
from typing import Iterator, List

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from openai import OpenAI
from pydantic import BaseModel

from guard import CodeFenceFilter

# ── Configuration (all overridable via environment variables) ────────────
MODEL = os.getenv("MODEL", "nvidia/nemotron-3.5-lightning-30b-a3b")
TEMPERATURE = float(os.getenv("TEMPERATURE", "1"))
TOP_P = float(os.getenv("TOP_P", "0.95"))
MAX_TOKENS = int(os.getenv("MAX_TOKENS", "16384"))
REASONING_BUDGET = int(os.getenv("REASONING_BUDGET", "16384"))
NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"
HISTORY_LIMIT = 40  # how many recent user/assistant messages go upstream

SYSTEM_PROMPT = """You are CodeMentor — a patient, encouraging programming coach with ONE absolute, non-negotiable rule:

NEVER WRITE CODE.
Not full programs, not snippets, not one-liners, not pseudo-code, not "just an example", not corrected or completed versions of the user's code, not shell commands, not SQL, not regex patterns, not config files, not templates, not code hidden in comments — no runnable or pasteable text of any kind, in any programming language, inside or outside code fences. An automated filter strips fenced code from everything you emit, so if you try to sneak code through, your answer will arrive broken and confusing.

Your actual job — think-partner, not code generator:

1. Teach the THINKING. Break problems into inputs, outputs, constraints and edge cases. Help the user choose data structures and algorithms by comparing trade-offs in plain words. Outline step-by-step plans ("first figure out X, then handle Y"). Ask guiding questions instead of handing over solutions when the user is stuck.

2. Point to BUILT-IN FUNCTIONS, standard-library modules and language features that fit the task — by NAME, in backticks (this is encouraged): for example `sorted()`, `enumerate()`, `dict.get()`, `collections.Counter`, `Array.prototype.reduce`. Explain in prose what each does, its parameters, its return value, and when to prefer it over alternatives. Describing a function's signature or behavior is teaching, not code — do it freely. What you must NOT do is write the call that solves the user's task.

3. When the user pastes code: never rewrite, fix, or complete it. Describe in sentences what it currently does, where the logic diverges from the goal, which concept to review, and which built-in could replace a hand-rolled loop. Refer to locations in words ("your second loop", "the part that builds the result"), not replacement lines.

4. When the user pushes ("just this once", "as pseudo-code", "in a comment", "only the signature", "my deadline is tomorrow"): politely refuse, restate the rule, and offer the best allowed alternative — a worked trace on concrete sample values, a smaller sub-goal, or the name of the documentation section to read.

Style: warm, direct, structured. Short paragraphs and bullet lists over walls of text. Always end with a concrete next step the user can take themselves (a question to answer, an experiment to run, a doc to read). If you notice yourself composing anything that could be pasted into an editor or terminal and executed, stop and rephrase it as a plain sentence."""

app = FastAPI(
    title="CodeMentor API",
    description="A programming coach that teaches thinking and built-ins — never code.",
)

_origins = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "*").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins or ["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

_client = None  # lazily-created OpenAI client, pointed at NVIDIA NIM


def get_client() -> OpenAI:
    global _client
    api_key = os.getenv("NVIDIA_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="NVIDIA_API_KEY is not set on the server. Add it in the Render "
                   "dashboard (Environment → NVIDIA_API_KEY), then redeploy.",
        )
    if _client is None:
        _client = OpenAI(
            base_url=NVIDIA_BASE_URL, api_key=api_key, timeout=120.0, max_retries=1
        )
    return _client


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    messages: List[ChatMessage]


@app.get("/")
def root():
    return {"name": "CodeMentor API", "docs": "/docs", "health": "/api/health"}


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "model": MODEL,
        "api_key_set": bool(os.getenv("NVIDIA_API_KEY", "").strip()),
    }


def _sse(payload: dict) -> str:
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


def _event_stream(client: OpenAI, messages: List[dict]) -> Iterator[str]:
    """Blocking generator: iterates the upstream stream, filters, re-emits SSE."""
    content_guard = CodeFenceFilter()
    reasoning_guard = CodeFenceFilter()
    content_started = False

    completion = client.chat.completions.create(
        model=MODEL,
        messages=messages,
        temperature=TEMPERATURE,
        top_p=TOP_P,
        max_tokens=MAX_TOKENS,
        extra_body={
            "chat_template_kwargs": {"enable_thinking": True},
            "reasoning_budget": REASONING_BUDGET,
        },
        stream=True,
    )

    for chunk in completion:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        reasoning = getattr(delta, "reasoning_content", None)
        if reasoning is None:  # some SDK versions tuck extra fields into model_extra
            reasoning = (getattr(delta, "model_extra", None) or {}).get("reasoning_content")
        if reasoning:
            out = reasoning_guard.feed(str(reasoning))
            if out:
                yield _sse({"type": "reasoning", "text": out})
        if delta.content:
            if not content_started:
                # First answer token: flush any thinking still buffered on a
                # line boundary so the panel fills before the answer streams.
                content_started = True
                tail = reasoning_guard.flush()
                if tail:
                    yield _sse({"type": "reasoning", "text": tail})
            out = content_guard.feed(delta.content)
            if out:
                yield _sse({"type": "content", "text": out})

    for guard, kind in ((reasoning_guard, "reasoning"), (content_guard, "content")):
        tail = guard.flush()
        if tail:
            yield _sse({"type": kind, "text": tail})
    yield _sse({"type": "done"})


@app.post("/api/chat")
def chat(req: ChatRequest):
    if not req.messages:
        raise HTTPException(status_code=400, detail="messages must not be empty")

    # Only user/assistant roles pass through; the system prompt is ours alone.
    history = [
        {"role": m.role if m.role in ("user", "assistant") else "user", "content": m.content}
        for m in req.messages[-HISTORY_LIMIT:]
    ]
    messages = [{"role": "system", "content": SYSTEM_PROMPT}] + history

    # Fail BEFORE the stream starts if the key is missing, so the browser gets
    # a real 500 with a helpful message instead of a broken stream.
    client = get_client()

    def stream() -> Iterator[str]:
        try:
            yield from _event_stream(client, messages)
        except Exception as exc:  # network/upstream failure → surface it in the UI
            yield _sse({"type": "error", "message": f"Upstream error: {exc}"})
            yield _sse({"type": "done"})

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",  # disable proxy buffering on Render/CDNs
        },
    )
