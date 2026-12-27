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

import asyncio
import base64
import hashlib
import hmac
import inspect
import json
import logging
import os
import re
import secrets
import time
from collections import defaultdict, deque
from typing import AsyncIterator, List
from urllib.parse import quote, urlencode

import httpx
import openai
from fastapi import FastAPI, Form, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, StreamingResponse
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from openai import AsyncOpenAI
from pydantic import BaseModel, Field

from completion import (
    DEFAULT_MODE,
    LANGUAGES,
    MAX_TOKENS as COMPLETION_MAX_TOKENS,
    MODES,
    build_messages,
    clean_completion,
    completion_scope,
    stop_sequences,
    trim_context,
)
from guard import CodeFenceFilter

logger = logging.getLogger("codementor")


def _env_flag(name: str, default: str = "0") -> bool:
    return os.getenv(name, default).strip().lower() in {"1", "true", "yes", "on"}


# ── Configuration (all overridable via environment variables) ────────────
MODEL = os.getenv("MODEL", "nvidia/nemotron-3.5-lightning-30b-a3b")
COMPLETION_MODEL = os.getenv("COMPLETION_MODEL", "").strip() or MODEL
COMPLETION_INSTRUCTIONS = os.getenv("COMPLETION_INSTRUCTIONS", "").strip()
TEMPERATURE = float(os.getenv("TEMPERATURE", "1"))
TOP_P = float(os.getenv("TOP_P", "0.95"))
MAX_TOKENS = int(os.getenv("MAX_TOKENS", "16384"))
REASONING_BUDGET = int(os.getenv("REASONING_BUDGET", "16384"))
NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
ALLOWED_COMPLETION_MODELS = {
    "default": {"provider": "nvidia", "model": None, "label": "Default (NVIDIA)"},
    "qwen/qwen3.8-27b": {"provider": "groq", "model": "qwen/qwen3.8-27b", "label": "Qwen 3.8 27B (Groq)"},
    "openai/gpt-oss-20b": {"provider": "groq", "model": "openai/gpt-oss-20b", "label": "GPT-OSS 20B (Groq)"},
    "openai/gpt-oss-120b": {"provider": "groq", "model": "openai/gpt-oss-120b", "label": "GPT-OSS 120B (Groq)"},
}
COMPLETION_TIMEOUT = 8.0  # seconds; a later suggestion is of no use to someone typing
HISTORY_LIMIT = 40  # how many recent user/assistant messages go upstream
MAX_MESSAGE_CHARS = int(os.getenv("MAX_MESSAGE_CHARS", "12000"))
MAX_TOTAL_CHAT_CHARS = int(os.getenv("MAX_TOTAL_CHAT_CHARS", "60000"))
MAX_INCOMING_CHARS = 100_000  # hard limit per field; longer input is refused
RATE_LIMIT_CHAT_RPM = int(os.getenv("RATE_LIMIT_CHAT_RPM", "20"))
RATE_LIMIT_COMPLETE_RPM = int(os.getenv("RATE_LIMIT_COMPLETE_RPM", "60"))

GITHUB_CLIENT_ID = os.getenv("GITHUB_CLIENT_ID", "").strip()
GITHUB_CLIENT_SECRET = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
GITHUB_OAUTH_SCOPE = os.getenv("GITHUB_OAUTH_SCOPE", "public_repo").strip() or "public_repo"
BACKEND_BASE_URL = os.getenv("BACKEND_BASE_URL", "").strip().rstrip("/")
FRONTEND_URL = os.getenv("FRONTEND_URL", "").strip().rstrip("/")
GH_SESSION_TTL = 8 * 3600  # seconds; user just reconnects after this
OAUTH_STATE_TTL = 600
AUTH_NONCE_TTL = 3600
MAX_STORE_ENTRIES = 5000
GH_CLIENT_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
ALLOWED_EMAILS = {
    e.strip().lower()
    for e in os.getenv("ALLOWED_EMAILS", "").replace(";", ",").replace(" ", ",").split(",")
    if "@" in e
}
REQUIRE_AUTH = _env_flag("REQUIRE_AUTH", "1")
APP_SESSION_TTL = 7 * 24 * 3600

# Signs session tokens and one-time login codes. Without it a random key is made
# at every start, so each restart (Render free naps after ~15 idle minutes)
# signs everyone out.
SESSION_SECRET = os.getenv("SESSION_SECRET", "").strip()
SESSIONS_SURVIVE_RESTART = len(SESSION_SECRET) >= 32
if not SESSIONS_SURVIVE_RESTART:
    if REQUIRE_AUTH:
        logger.warning(
            "SESSION_SECRET is missing or shorter than 32 characters: "
            "everyone will be signed out whenever the server restarts."
        )
    SESSION_SECRET = secrets.token_urlsafe(32)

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
    allow_headers=["Authorization", "Content-Type", "X-App-Session"],
)


@app.middleware("http")
async def _security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


_client = None  # lazily-created AsyncOpenAI client, pointed at NVIDIA NIM
_groq_client = None  # lazily-created AsyncOpenAI client, pointed at Groq
_google_request = google_requests.Request()

# ── Signed tokens and in-memory stores ───────────────────────────────────
# App sessions, Google login codes (nonces) and GitHub login states are signed
# tokens. The server stores nothing when it hands one out, so they survive a
# restart and nobody can push other people's login codes out of a full store.
#
# The GitHub token itself never reaches the browser: the browser holds a random
# session id and the token stays in this process.
_gh_sessions: dict = {}   # session id -> {"token", "login", "created"}
_spent_tokens: dict = {}  # id of a used or signed-out token -> its expiry timestamp
_rate_limits: dict = defaultdict(deque)  # (bucket, key) -> deque[timestamp]


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _signature(kind: str, body: str) -> str:
    return _b64(hmac.new(SESSION_SECRET.encode(), f"{kind}:{body}".encode(), hashlib.sha256).digest())


def _make_token(kind: str, ttl: int, **data) -> str:
    """Return `payload.signature`. `kind` stops one token type passing as another."""
    payload = {**data, "exp": int(time.time()) + ttl, "id": secrets.token_urlsafe(12)}
    body = _b64(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode())
    return f"{body}.{_signature(kind, body)}"


def _read_token(kind: str, token: str):
    """Return the payload of a valid, unexpired, unspent token, else None."""
    body, _, signature = token.partition(".")
    if not hmac.compare_digest(signature.encode(), _signature(kind, body).encode()):
        return None
    payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    if payload["exp"] < time.time() or payload["id"] in _spent_tokens:
        return None
    return payload


def _spend_token(payload: dict) -> None:
    """Make sure a token cannot be used again."""
    _sweep_stores()
    _cap_store(_spent_tokens)
    _spent_tokens[payload["id"]] = payload["exp"]


def _sweep_stores() -> None:
    now = time.time()
    for sid in [k for k, info in _gh_sessions.items() if info["created"] + GH_SESSION_TTL < now]:
        _gh_sessions.pop(sid, None)
    for token_id in [k for k, exp in _spent_tokens.items() if exp < now]:
        _spent_tokens.pop(token_id, None)


def _cap_store(store: dict) -> None:
    while len(store) >= MAX_STORE_ENTRIES:
        oldest = next(iter(store))
        store.pop(oldest, None)


def _bearer(request: Request, header_name: str = "authorization") -> str:
    header = request.headers.get(header_name, "")
    return header[len("Bearer "):].strip() if header.startswith("Bearer ") else ""


def _app_session(request: Request):
    for token in (request.headers.get("x-app-session", "").strip(), _bearer(request)):
        info = _read_token("session", token) if token else None
        # Checked on every request, so taking an email off the list works at once.
        if info and info["email"] in ALLOWED_EMAILS:
            return info
    return None


def _require_app_auth(request: Request):
    if not REQUIRE_AUTH:
        return None
    info = _app_session(request)
    if not info:
        raise HTTPException(status_code=401, detail="Sign in to use the tutor.")
    return info


def _client_key(request: Request, session_info=None) -> str:
    if session_info and session_info.get("email"):
        return f"user:{session_info['email']}"
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if fwd:
        return f"ip:{fwd}"
    host = request.client.host if request.client else "unknown"
    return f"ip:{host}"


def _check_rate_limit(bucket: str, key: str, limit: int, window: float = 60.0) -> None:
    if limit <= 0:
        return
    now = time.time()
    cutoff = now - window
    if len(_rate_limits) > 2000:
        stale = [k for k, q in _rate_limits.items() if not q or q[-1] < cutoff]
        for k in stale:
            _rate_limits.pop(k, None)
    q = _rate_limits[(bucket, key)]
    while q and q[0] < cutoff:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please wait a moment and try again.",
        )
    q.append(now)


def _frontend_origin() -> str:
    if FRONTEND_URL:
        return FRONTEND_URL
    if _origins and "*" not in _origins:
        return _origins[0].rstrip("/")
    return ""


def _backend_origin(request: Request) -> str:
    if BACKEND_BASE_URL:
        return BACKEND_BASE_URL
    base = str(request.base_url).rstrip("/")
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if proto == "https" and base.startswith("http://"):
        return "https://" + base[len("http://"):]
    return base


def _github_redirect(frontend: str, fragment: str) -> RedirectResponse:
    return RedirectResponse(f"{frontend}/#{fragment}", status_code=303)


def _gh_headers(token: str) -> dict:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "codementor-practice",
    }


def _gh_error_message(response: httpx.Response) -> str:
    try:
        return str(response.json().get("message") or f"HTTP {response.status_code}")
    except Exception:
        return f"HTTP {response.status_code}"


def _session_token(request: Request) -> str:
    sid = _bearer(request)
    info = _gh_sessions.get(sid)
    if not info or info["created"] + GH_SESSION_TTL < time.time():
        _gh_sessions.pop(sid, None)
        raise HTTPException(status_code=401, detail="Connect GitHub again.")
    return info["token"]


def _clean_repo_name(raw: str) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", raw.strip()).strip("-._")
    return name[:100]


@app.get("/api/auth/config")
def auth_config():
    return {
        "google_client_id": GOOGLE_CLIENT_ID,
        "google_nonce": _make_token("nonce", AUTH_NONCE_TTL) if GOOGLE_CLIENT_ID else "",
        "require_auth": REQUIRE_AUTH,
        "github_configured": bool(GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET),
        "github_private_supported": GITHUB_OAUTH_SCOPE == "repo",
        "groq_configured": bool(os.getenv("GROQ_API_KEY", "").strip()),
        "completion_models": [
            {"id": k, "provider": v["provider"], "label": v["label"]}
            for k, v in ALLOWED_COMPLETION_MODELS.items()
        ],
    }


class GoogleLoginRequest(BaseModel):
    credential: str = Field(..., min_length=1, max_length=8192)
    nonce: str = Field("", max_length=256)


async def _verify_google_credential(credential: str, expected_nonce: str = ""):
    if not GOOGLE_CLIENT_ID or not ALLOWED_EMAILS:
        raise HTTPException(
            status_code=503,
            detail="Google sign-in is not configured on the server.",
        )
    try:
        data = await asyncio.to_thread(
            id_token.verify_oauth2_token,
            credential,
            _google_request,
            GOOGLE_CLIENT_ID,
        )
    except ValueError:
        raise HTTPException(status_code=401, detail="Google sign-in failed.")
    except Exception:
        logger.exception("Google token verification error")
        raise HTTPException(status_code=502, detail="Could not verify the Google token.")

    if data.get("iss") not in {"accounts.google.com", "https://accounts.google.com"}:
        raise HTTPException(status_code=401, detail="Invalid token issuer.")

    # Google copies our one-time code into the signed token. Requiring it stops a
    # token captured somewhere else from being replayed here.
    token_nonce = str(data.get("nonce") or "")
    nonce = _read_token("nonce", token_nonce)
    if not nonce or (expected_nonce and token_nonce != expected_nonce):
        raise HTTPException(status_code=401, detail="Sign-in session expired. Please try again.")
    _spend_token(nonce)

    if not (data.get("email_verified") is True or str(data.get("email_verified", "")).lower() == "true"):
        raise HTTPException(status_code=401, detail="The Google account email is not verified.")
    email = str(data.get("email", "")).strip().lower()
    if email not in ALLOWED_EMAILS:
        raise HTTPException(status_code=403, detail="This email is not on the allowlist.")
    return email, str(data.get("name") or ""), token_nonce


def _create_app_session(email: str, name: str) -> str:
    return _make_token("session", APP_SESSION_TTL, email=email, name=name)


@app.post("/api/auth/google")
async def auth_google(req: GoogleLoginRequest):
    email, name, _ = await _verify_google_credential(req.credential, expected_nonce=req.nonce.strip())
    sid = _create_app_session(email, name)
    return {"session": sid, "email": email, "name": name}


@app.post("/api/auth/google/callback")
async def auth_google_callback(request: Request, g_csrf_token: str = Form(""), credential: str = Form("")):
    frontend = _frontend_origin()
    if not frontend:
        raise HTTPException(status_code=400, detail="Frontend origin is not configured.")
    cookie_csrf = request.cookies.get("g_csrf_token", "")
    # Note: when frontend (Vercel) and backend (Render) live on different domains,
    # browsers do not send the frontend's g_csrf_token cookie on Google's cross-site
    # POST to login_uri; enforce double-submit whenever the cookie is present, and
    # rely on the signed JWT's single-use nonce + g_csrf_token presence cross-domain.
    if (
        not credential
        or not g_csrf_token
        or (cookie_csrf and not secrets.compare_digest(cookie_csrf, g_csrf_token))
    ):
        return _github_redirect(frontend, "auth_error=" + quote("Google sign-in failed the security check."))
    try:
        email, name, nonce = await _verify_google_credential(credential)
    except HTTPException as exc:
        return _github_redirect(frontend, "auth_error=" + quote(str(exc.detail)))
    sid = _create_app_session(email, name)
    # The page only accepts the session if it asked for this nonce itself, so a
    # link carrying somebody else's session is ignored.
    return _github_redirect(frontend, urlencode({"auth": sid, "nonce": nonce}))


@app.get("/api/auth/me")
def auth_me(request: Request):
    info = _app_session(request)
    if not info:
        raise HTTPException(status_code=401, detail="Not signed in.")
    return {"email": info["email"], "name": info["name"]}


@app.post("/api/auth/logout")
def auth_logout(request: Request):
    info = _app_session(request)
    if info:
        _spend_token(info)
    return {"ok": True}


@app.get("/auth/github/login")
def github_login(request: Request, client: str = ""):
    frontend = _frontend_origin()
    if not frontend:
        raise HTTPException(status_code=400, detail="Frontend origin is not configured.")
    if not (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET):
        return _github_redirect(frontend, "gh_error=" + quote("GitHub is not configured on the server."))
    # `client` is a random value the browser keeps. It comes back with the result,
    # so the page can tell its own login from a link somebody else prepared.
    if not GH_CLIENT_RE.match(client):
        return _github_redirect(frontend, "gh_error=" + quote("Refresh the page, then connect GitHub again."))
    state = _make_token("gh-state", OAUTH_STATE_TTL, client=client)
    params = urlencode(
        {
            "client_id": GITHUB_CLIENT_ID,
            "redirect_uri": f"{_backend_origin(request)}/auth/github/callback",
            "scope": GITHUB_OAUTH_SCOPE,
            "state": state,
        }
    )
    return RedirectResponse("https://github.com/login/oauth/authorize?" + params)


@app.get("/auth/github/callback")
async def github_callback(request: Request, code: str = "", state: str = ""):
    frontend = _frontend_origin()
    if not frontend:
        raise HTTPException(status_code=400, detail="Frontend origin is not configured.")
    if not (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET):
        return _github_redirect(frontend, "gh_error=" + quote("GitHub is not configured on the server."))
    login_state = _read_token("gh-state", state)
    if not login_state or not code:
        return _github_redirect(frontend, "gh_error=" + quote("GitHub login expired, try again."))

    token = ""
    login = ""
    try:
        async with httpx.AsyncClient(timeout=30) as http:
            token_res = await http.post(
                "https://github.com/login/oauth/access_token",
                json={
                    "client_id": GITHUB_CLIENT_ID,
                    "client_secret": GITHUB_CLIENT_SECRET,
                    "code": code,
                    "redirect_uri": f"{_backend_origin(request)}/auth/github/callback",
                },
                headers={"Accept": "application/json"},
            )
            token = str(token_res.json().get("access_token") or "")
            if token:
                user_res = await http.get("https://api.github.com/user", headers=_gh_headers(token))
                if user_res.status_code == 200:
                    login = str(user_res.json().get("login") or "")
    except Exception:
        logger.exception("GitHub OAuth token exchange failed")
        token = ""
    if not token:
        return _github_redirect(frontend, "gh_error=" + quote("GitHub did not return a token."))

    _spend_token(login_state)
    _cap_store(_gh_sessions)
    sid = secrets.token_urlsafe(24)
    _gh_sessions[sid] = {"token": token, "login": login, "created": time.time()}
    return _github_redirect(frontend, urlencode({"gh": sid, "client": login_state["client"]}))


@app.get("/auth/github/me")
def github_me(request: Request):
    sid = _bearer(request)
    info = _gh_sessions.get(sid)
    if not info or info["created"] + GH_SESSION_TTL < time.time():
        _gh_sessions.pop(sid, None)
        raise HTTPException(status_code=401, detail="Not connected.")
    return {"login": info["login"]}


@app.post("/auth/github/logout")
def github_logout(request: Request):
    sid = _bearer(request)
    if sid:
        _gh_sessions.pop(sid, None)
    return {"ok": True}


@app.get("/github/repo")
async def github_repo(request: Request, name: str = ""):
    _require_app_auth(request)
    token = _session_token(request)
    repo_name = _clean_repo_name(name)
    if not repo_name:
        raise HTTPException(status_code=400, detail="Repository name is required.")
    headers = _gh_headers(token)
    async with httpx.AsyncClient(timeout=30) as http:
        user_res = await http.get("https://api.github.com/user", headers=headers)
        if user_res.status_code == 401:
            raise HTTPException(status_code=401, detail="GitHub token expired, connect again.")
        if user_res.status_code != 200:
            raise HTTPException(status_code=502, detail="Could not read the GitHub account.")
        owner = user_res.json()["login"]
        repo_full = f"{owner}/{repo_name}"
        check = await http.get(f"https://api.github.com/repos/{repo_full}", headers=headers)
        if check.status_code == 200:
            j = check.json()
            return {"exists": True, "repo": repo_full, "private": bool(j.get("private", True))}
        if check.status_code == 404:
            return {"exists": False, "repo": repo_full}
        raise HTTPException(status_code=502, detail="Could not check the repository.")


class GitHubPushRequest(BaseModel):
    repo: str = Field(..., min_length=1, max_length=120)
    private: bool = False
    path: str = Field(..., min_length=1, max_length=256)
    content: str = Field(..., max_length=2_000_000)
    message: str = Field("", max_length=200)


@app.post("/github/push")
async def github_push(req: GitHubPushRequest, request: Request):
    _require_app_auth(request)
    token = _session_token(request)
    name = _clean_repo_name(req.repo)
    if not name:
        raise HTTPException(status_code=400, detail="Repository name is required.")
    path = req.path.strip().lstrip("/")
    if (
        not path
        or "\\" in path
        or any(part.strip() in ("", ".", "..") for part in path.split("/"))
    ):
        raise HTTPException(status_code=400, detail="Invalid file path.")
    encoded_path = quote(path, safe="/")
    message = req.message.strip() or f"Practice update — {time.strftime('%Y-%m-%d %H:%M')}"
    headers = _gh_headers(token)
    want_private = bool(req.private and GITHUB_OAUTH_SCOPE == "repo")

    async with httpx.AsyncClient(timeout=60) as http:
        user_res = await http.get("https://api.github.com/user", headers=headers)
        if user_res.status_code == 401:
            raise HTTPException(status_code=401, detail="GitHub token expired, connect again.")
        if user_res.status_code != 200:
            raise HTTPException(status_code=502, detail="Could not read the GitHub account.")
        owner = user_res.json()["login"]
        repo_full = f"{owner}/{name}"

        created = False
        repo_info = await http.get(f"https://api.github.com/repos/{repo_full}", headers=headers)
        if repo_info.status_code == 404:
            repo_res = await http.post(
                "https://api.github.com/user/repos",
                headers=headers,
                json={
                    "name": name,
                    "private": want_private,
                    "auto_init": True,
                    "description": "Practice code written in CodeMentor.",
                },
            )
            if repo_res.status_code == 201:
                created = True
                repo_info = repo_res
            else:
                raise HTTPException(
                    status_code=502,
                    detail="Could not create the repository: " + _gh_error_message(repo_res),
                )
        elif repo_info.status_code != 200:
            raise HTTPException(status_code=502, detail="Could not access the repository.")

        repo_json = repo_info.json() if repo_info.status_code in (200, 201) else {}
        branch = str(repo_json.get("default_branch") or "main")

        sha = None
        get_res = await http.get(
            f"https://api.github.com/repos/{repo_full}/contents/{encoded_path}",
            headers=headers,
            params={"ref": branch},
        )
        if get_res.status_code == 200:
            sha = get_res.json().get("sha")

        put_res = await http.put(
            f"https://api.github.com/repos/{repo_full}/contents/{encoded_path}",
            headers=headers,
            json={
                "message": message,
                "content": base64.b64encode(req.content.encode("utf-8")).decode("ascii"),
                "branch": branch,
                **({"sha": sha} if sha else {}),
            },
        )
        if put_res.status_code not in (200, 201):
            raise HTTPException(
                status_code=502,
                detail="Could not push the file: " + _gh_error_message(put_res),
            )
        html_url = put_res.json().get("content", {}).get("html_url") or (
            f"https://github.com/{repo_full}/blob/{branch}/{encoded_path}"
        )

    return {"created": created, "repo": repo_full, "path": path, "branch": branch, "html_url": html_url}


def get_client() -> AsyncOpenAI:
    global _client
    api_key = os.getenv("NVIDIA_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="NVIDIA_API_KEY is not set on the server. Add it in the Render "
                   "dashboard (Environment → NVIDIA_API_KEY), then redeploy.",
        )
    if _client is None:
        _client = AsyncOpenAI(
            base_url=NVIDIA_BASE_URL, api_key=api_key, timeout=120.0, max_retries=1
        )
    return _client


def get_groq_client() -> AsyncOpenAI:
    global _groq_client
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="GROQ_API_KEY is not set on the server. Add it in the Render "
                   "dashboard (Environment → GROQ_API_KEY), then redeploy.",
        )
    if _groq_client is None:
        _groq_client = AsyncOpenAI(
            base_url=GROQ_BASE_URL, api_key=api_key, timeout=60.0, max_retries=1
        )
    return _groq_client


class ChatMessage(BaseModel):
    role: str = Field(..., max_length=32)
    content: str = Field(..., max_length=MAX_INCOMING_CHARS)


class ChatRequest(BaseModel):
    messages: List[ChatMessage] = Field(..., max_length=1000)


class CompleteRequest(BaseModel):
    language: str = Field(..., max_length=32)
    prefix: str = Field(..., max_length=MAX_INCOMING_CHARS)
    suffix: str = Field("", max_length=MAX_INCOMING_CHARS)
    mode: str = Field(DEFAULT_MODE, max_length=32)
    instructions: str = Field("", max_length=350)
    model: str = Field("", max_length=120)
    variables: str = Field("", max_length=4000)
    avoid: List[str] = Field(default_factory=list, max_length=4)


@app.get("/")
def root():
    return {"name": "CodeMentor API", "docs": "/docs", "health": "/api/health"}


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "model": MODEL,
        "api_key_set": bool(os.getenv("NVIDIA_API_KEY", "").strip()),
        "auth_configured": bool(GOOGLE_CLIENT_ID and ALLOWED_EMAILS and _frontend_origin()),
        "sessions_survive_restart": SESSIONS_SURVIVE_RESTART,
    }


def _sse(payload: dict) -> str:
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


async def _iter_chunks(completion) -> AsyncIterator:
    """Iterate either an AsyncStream (AsyncOpenAI) or a sync iterable (test mocks)."""
    if hasattr(completion, "__aiter__"):
        async for chunk in completion:
            yield chunk
    else:
        for chunk in completion:
            yield chunk


async def _event_stream(client, messages: List[dict]) -> AsyncIterator[str]:
    """Async generator: iterates the upstream stream, filters, re-emits SSE."""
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
    if inspect.isawaitable(completion):
        completion = await completion

    async for chunk in _iter_chunks(completion):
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


_model_busy_until: dict = {}  # completion model id -> when to try it again


def _models_to_try(chosen: str) -> List[str]:
    """The chosen model, then others to use while it is over its limit.

    Every student shares the limits of one API key, so a busy class reaches them
    quickly. Each model has its own limit: moving on keeps suggestions coming.
    """
    ready_key = {
        "nvidia": bool(os.getenv("NVIDIA_API_KEY", "").strip()),
        "groq": bool(os.getenv("GROQ_API_KEY", "").strip()),
    }
    others = [m for m, spec in ALLOWED_COMPLETION_MODELS.items() if m != chosen and ready_key[spec["provider"]]]
    now = time.time()
    free = [m for m in [chosen] + others if _model_busy_until.get(m, 0) <= now]
    return (free or [chosen])[:3]


def _rest_model(model: str, err: Exception) -> None:
    """Leave a failing model alone for a while."""
    seconds = 20.0
    if isinstance(err, openai.RateLimitError):
        try:
            seconds = min(60.0, max(5.0, float(err.response.headers["retry-after"])))
        except (KeyError, ValueError):
            pass
    elif isinstance(err, (openai.NotFoundError, openai.PermissionDeniedError)):
        seconds = 600.0  # not a busy moment: this key cannot use the model
    _model_busy_until[model] = time.time() + seconds


async def _ask_completion_model(model: str, scope: str, request: dict):
    spec = ALLOWED_COMPLETION_MODELS[model]
    kwargs = dict(request)
    if spec["provider"] == "groq":
        client = get_groq_client()
        kwargs["model"] = spec["model"]
        if spec["model"].startswith("qwen/"):
            kwargs["reasoning_effort"] = "none"
            kwargs["max_completion_tokens"] = COMPLETION_MAX_TOKENS[scope]
        else:
            # GPT-OSS always thinks first, and those tokens count too.
            kwargs["reasoning_effort"] = "low"
            kwargs["max_completion_tokens"] = 512
    else:
        client = get_client()
        kwargs["model"] = COMPLETION_MODEL
        kwargs["max_tokens"] = COMPLETION_MAX_TOKENS[scope]
        if "nemotron" in COMPLETION_MODEL.lower() or "qwen3" in COMPLETION_MODEL.lower():
            kwargs["extra_body"] = {"chat_template_kwargs": {"enable_thinking": False}}
    if hasattr(client, "with_options"):
        client = client.with_options(max_retries=0)  # another model is faster than waiting
    answer = client.chat.completions.create(**kwargs)
    return await answer if inspect.isawaitable(answer) else answer


@app.post("/api/complete")
async def complete(req: CompleteRequest, request: Request):
    session_info = _require_app_auth(request)
    _check_rate_limit("complete", _client_key(request, session_info), RATE_LIMIT_COMPLETE_RPM)

    chosen = req.model.strip() or "default"
    if chosen not in ALLOWED_COMPLETION_MODELS:
        raise HTTPException(status_code=400, detail="Unsupported completion model.")
    if not req.prefix.strip():
        return {"completion": "", "model": chosen}

    lang = req.language.strip().lower()
    if lang not in LANGUAGES:
        lang = "python"
    mode = req.mode.strip().lower()
    if mode not in MODES:
        mode = DEFAULT_MODE
    # The clean-up step sees more code than the model does: it checks the syntax
    # of the whole program, while the model only needs the nearby lines. A short
    # prompt also leaves more room under the models' tokens-per-minute limits.
    prefix = trim_context(req.prefix, 20000)
    suffix = req.suffix[:1200]
    rules = re.sub(r"[\x00-\x1f]+", " ", req.instructions or COMPLETION_INSTRUCTIONS)[:350].strip()
    variables = re.sub(r"[<>]", "", req.variables)[:2000].strip()
    avoid = [text[:800] for text in req.avoid if text.strip()]
    scope = completion_scope(prefix, lang, suffix) if mode == "copilot" else "line"
    model_request = {
        "messages": build_messages(
            lang, mode, scope, trim_context(prefix, 3000), suffix[:600], rules, variables, avoid
        ),
        "temperature": 0.7 if avoid else 0.15,
        "top_p": 0.9,
        "stop": stop_sequences(scope, lang),
        "stream": False,
        "timeout": COMPLETION_TIMEOUT,
    }

    started = time.time()
    problem = None
    for model in _models_to_try(chosen):
        if problem and time.time() - started > COMPLETION_TIMEOUT / 2:
            break  # too late to be useful
        try:
            answer = await _ask_completion_model(model, scope, model_request)
            if not answer.choices:
                return {"completion": "", "model": model}
            choice = answer.choices[0]
            text = clean_completion(
                prefix, suffix, choice.message.content or "", lang, mode, scope,
                cut_off=getattr(choice, "finish_reason", None) == "length", variables=variables,
            )
            if text.strip() in {seen.strip() for seen in avoid}:
                text = ""
            return {"completion": text, "model": model}
        except HTTPException:
            raise
        except openai.APIError as err:
            logger.warning("Completion model %s failed: %s", model, type(err).__name__)
            _rest_model(model, err)
            problem = problem or err
        except Exception:
            logger.exception("Completion request failed")
            raise HTTPException(status_code=502, detail="Could not generate completion. Please try again.")

    if isinstance(problem, openai.RateLimitError):
        raise HTTPException(status_code=429, detail="The AI models are busy. Suggestions will be back in a moment.")
    if isinstance(problem, openai.APITimeoutError):
        raise HTTPException(status_code=504, detail="The AI model took too long to answer.")
    raise HTTPException(status_code=502, detail="This AI model is not available. Pick another one.")


def _fit_history(incoming: List[ChatMessage]) -> List[dict]:
    """Shorten a conversation to the model's limits instead of refusing it.

    Old messages are shortened or left out; the newest one is never changed.
    Only user/assistant roles pass through: the system prompt is ours alone.
    """
    newest = incoming[-1].content
    if len(newest) > MAX_MESSAGE_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"Your message is too long ({len(newest):,} characters). "
                   f"Please keep it under {MAX_MESSAGE_CHARS:,}.",
        )
    history: List[dict] = []
    total = 0
    for m in reversed(incoming[-HISTORY_LIMIT:]):
        content = m.content
        if len(content) > MAX_MESSAGE_CHARS:
            content = content[:MAX_MESSAGE_CHARS] + "\n[shortened]"
        total += len(content)
        if history and total > MAX_TOTAL_CHAT_CHARS:
            break
        history.append({"role": m.role if m.role in ("user", "assistant") else "user", "content": content})
    history.reverse()
    # A conversation should open with the student, not with half an exchange.
    while len(history) > 1 and history[0]["role"] == "assistant":
        history.pop(0)
    return history


@app.post("/api/chat")
async def chat(req: ChatRequest, request: Request):
    if not req.messages:
        raise HTTPException(status_code=400, detail="messages must not be empty")

    session_info = _require_app_auth(request)
    _check_rate_limit("chat", _client_key(request, session_info), RATE_LIMIT_CHAT_RPM)

    history = _fit_history(req.messages)
    messages = [{"role": "system", "content": SYSTEM_PROMPT}] + history

    # Fail BEFORE the stream starts if the key is missing, so the browser gets
    # a real 500 with a helpful message instead of a broken stream.
    client = get_client()

    async def stream() -> AsyncIterator[str]:
        try:
            async for frame in _event_stream(client, messages):
                yield frame
        except Exception:  # network/upstream failure → log detail server-side, surface safe message
            logger.exception("Upstream chat stream failed")
            yield _sse({"type": "error", "message": "Upstream service error. Please try again in a moment."})
            yield _sse({"type": "done"})

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",  # disable proxy buffering on Render/CDNs
        },
    )
