# CodeMentor

Official programming coaching platform for the **IEEE Computer Society MNU Student Chapter**.

CodeMentor helps students think through programming problems, learn the right built-in tools, and practice coding in a guided environment — without giving full code solutions.

![CodeMentor home](docs/screenshots/02-home.png)

## Website Documentation
- Full visual documentation: [docs/WEBSITE_DOCUMENTATION.md](docs/WEBSITE_DOCUMENTATION.md)

## What the website includes
- **AI coaching chat** for step-by-step problem solving (no full code answers).
- **Code Practice lab** for Python, Dart, Flutter, and C#, with optional AI suggestions while typing.
- **Google sign-in + allowlist** access control.
- **GitHub export** for pushing practice files.
- **Responsive IEEE CS MNU branded UI** for desktop and mobile.

Powered by NVIDIA NIM (`nvidia/nemotron-3.5-lightning-30b-a3b` backend-configurable), deployed with **FastAPI on Render** (backend) and a static frontend on **Vercel**.

## How the "coach, not code writer" rule works in the chat

| Layer | Where | What it does |
| --- | --- | --- |
| 1. Strict system prompt | `backend/main.py` | The model is told to coach, name built-ins, describe bugs in words, and refuse requests for code — including pseudo-code and "just an example". |
| 2. Streaming code filter | `backend/guard.py` | `CodeFenceFilter` runs on the token stream itself: fenced ``` blocks (even split across chunks, even unterminated) are stripped and replaced with a note. The reasoning/"thinking" stream is filtered too. |

Naming built-ins in inline backticks (`enumerate()`, `dict.get()`) is allowed
on purpose — that's the product.

**The limit:** the filter catches code *blocks*. Code written as plain lines,
without a fence, is only prevented by the system prompt.

`NVIDIA_API_KEY` lives only on the server; the browser talks to your backend,
never to NVIDIA directly.

## AI suggestions in the practice lab

While a student types, the lab can suggest the next bit of code in grey.

| Key | What it does |
| --- | --- |
| **Tab** | Takes the suggestion. In Copilot style, the next line is suggested right after |
| **Ctrl+→** | Takes one word of it |
| **Alt+]** / **Alt+[** | Another suggestion / the one before |
| **Esc** | Hides it |
| **Enter** | Picks the highlighted item of the hint list. When the word is already finished, or no list is open, it gives a new line with the right indentation |

"AI rules" sets the style:

| Style | What it suggests |
| --- | --- |
| **Coach** (default) | The rest of the current line, never more |
| **Built-ins only** | Only calls to standard functions and methods. For Python the server checks this; for other languages it is only asked of the model |
| **Copilot** | Up to 4 lines, plus imports. This does write code for the student. In Python it stops before a name that does not exist, such as an `X` nobody defined |
| **Off** | Nothing |

**Limits.** All students share the limits of your API keys, so the page asks for
one suggestion at a time and not inside comments or strings. When a model is over
its limit, the server uses another one for a while (set both `NVIDIA_API_KEY` and
`GROQ_API_KEY` for this) and "AI rules" says which.

**What is sent.** The code near the cursor goes to NVIDIA or Groq. In a notebook,
the names, types and sizes of the variables and the column names of tables go
along, so the AI does not invent them. The values are not sent.

The logic is in `backend/completion.py` and `frontend/js/completion.js`.

## Project structure

```
codementor/
├── render.yaml              # Render Blueprint: auto-creates the backend service
├── .gitignore
├── backend/                 # deployed on Render
│   ├── main.py              # FastAPI app, NVIDIA streaming, system prompt
│   ├── guard.py             # the streaming no-code filter
│   ├── completion.py        # AI suggestions: prompt and clean-up of the answer
│   ├── requirements.txt
│   └── tests/               # filter, AI suggestions and API (model is mocked)
├── frontend/                # deployed on Vercel (static, no build step)
│   ├── index.html
│   ├── styles.css
│   ├── pyodide-worker.js    # runs Python in the browser
│   └── js/                  # loaded in the order listed in index.html
│       ├── state.js         # settings, shared state, saved data
│       ├── chat.js          # messages and conversations
│       ├── practice.js      # running code
│       ├── github.js        # GitHub export
│       ├── auth.js          # Google sign-in
│       ├── notebook.js      # Python notebook
│       ├── send.js          # sending a message, reading the stream
│       ├── hint-data.js     # built-ins shown in the hint popup
│       └── completion.js    # hint popup, AI suggestions, editor keys
├── frontend-tests/          # browser tests (headless Chrome, fake backend)
└── tools/
    └── mock_server.py       # try the UI with no API key (canned response)
```

---

## Prerequisites

- Accounts: **GitHub**, **Render** (free plan works), **Vercel** (free plan works), **NVIDIA** (build.nvidia.com).
- For local dev only: Python 3.10+. Nothing else — no Node build step.

## Step 1 — Get an NVIDIA API key

1. Go to <https://build.nvidia.com> and sign in / sign up.
2. Open any model page and click **Get API Key** (or go to your profile → **API Keys**).
3. Generate and copy the key (it starts with `nvapi-…`).
4. Keep it secret: don't commit it, don't put it in the frontend.

## Step 2 — Push this project to GitHub

```bash
cd codementor
git init
git add .
git commit -m "CodeMentor: no-code programming coach"
# create an empty repo on github.com first, then:
git remote add origin https://github.com/<you>/codementor.git
git branch -M main
git push -u origin main
```

## Step 3 — Deploy the backend on Render

1. Go to <https://dashboard.render.com> → **New** → **Blueprint**.
2. Select your `codementor` repo. Render reads `render.yaml` and proposes one
   web service: `codementor-api`.
3. Render asks for the values marked `sync: false`. Fill in at least
   `NVIDIA_API_KEY` (your `nvapi-…` key). Sign-in is on by default, so also set
   the three values in **Step 3b**, or nobody can get in.
4. Click **Apply** / **Deploy** and wait for the service to go **Live** (a few
   minutes on the free plan).
5. Note your URL, e.g. `https://codementor-api.onrender.com`, and test it:

   ```
   https://codementor-api.onrender.com/api/health
   ```

   Expected: `"status":"ok"`, `"api_key_set":true`, `"auth_configured":true` and
   `"sessions_survive_restart":true`.

   Bonus: `https://codementor-api.onrender.com/docs` is a live Swagger UI.

> **Free-plan note:** Render sleeps the service after ~15 minutes idle. The
> first message after a nap takes ~30–60 s (cold start); later replies are fast.

## Step 3b — Sign-in and other settings

Set these in Render → `codementor-api` → **Environment**:

| Variable | Needed | What it is |
| --- | --- | --- |
| `REQUIRE_AUTH` | – | `1` (default): only allowed people can use the app. `0`: open to everyone, on your API key |
| `GOOGLE_CLIENT_ID` | for sign-in | Google Cloud → APIs & Services → Credentials → OAuth client ID (Web). Add your Vercel URL as an *authorized JavaScript origin* and `https://<backend>/api/auth/google/callback` as an *authorized redirect URI* |
| `ALLOWED_EMAILS` | for sign-in | Comma-separated Google addresses that may sign in. Removing one ends that session at once |
| `FRONTEND_URL` | for sign-in | Your Vercel URL. Sign-in sends people back here |
| `SESSION_SECRET` | recommended | Signs logins so they last 7 days, also when the server restarts. `render.yaml` creates it. If it is missing, make one with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Changing it signs everyone out |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | for GitHub export | GitHub → Settings → Developer settings → OAuth Apps. Callback URL: `https://<backend>/auth/github/callback` |
| `BACKEND_BASE_URL` | for GitHub export | Your Render URL |
| `GROQ_API_KEY` | optional | Turns on the Groq models under "AI rules" |

## Step 4 — Point the frontend at your backend

In `frontend/js/state.js`, update `DEFAULT_BACKEND_URL` to your Render URL:

```js
const DEFAULT_BACKEND_URL = "https://codementor-api.onrender.com";
```

Commit and push:

```bash
git add frontend/js/state.js
git commit -m "Point frontend at Render backend"
git push
```

## Step 5 — Deploy the frontend on Vercel

1. Go to <https://vercel.com/new> and **Import** the same repo.
2. Configure:
   - **Framework Preset:** `Other`
   - **Root Directory:** `frontend`  ← important (click "Edit" next to Root Directory)
   - Build Command / Output Directory: leave empty (it's plain static files)
3. Click **Deploy**. You'll get a URL like `https://codementor-xxx.vercel.app`.
4. Open it — the chat should load.

## Step 6 — Lock down CORS (don't skip)

Right now the backend accepts requests from any origin (`ALLOWED_ORIGINS=*`),
which is fine for local dev but sloppy for production.

1. Render dashboard → `codementor-api` → **Environment**.
2. Set `ALLOWED_ORIGINS` to your Vercel URL:

   ```
   ALLOWED_ORIGINS = https://codementor-xxx.vercel.app
   ```

3. **Save Changes** (Render redeploys automatically). Multiple origins are
   comma-separated: `https://a.vercel.app,https://b.vercel.app`.

## Step 7 — Verify end to end

- [ ] `/api/health` on Render returns `api_key_set: true`
- [ ] Vercel site loads, starter cards visible
- [ ] Click a starter card → "Thinking" panel streams, then the answer
- [ ] Ask *"just give me the code"* → the model refuses, and even if it tried,
      fenced blocks are stripped server-side
- [ ] Refresh the page → history is restored (localStorage)

---

## Local development

**Backend** (terminal 1):

```bash
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
export NVIDIA_API_KEY=nvapi-…                        # PowerShell: $env:NVIDIA_API_KEY="nvapi-…"
export REQUIRE_AUTH=0                                # PowerShell: $env:REQUIRE_AUTH="0"  (no Google sign-in locally)
python -m uvicorn main:app --reload --port 8000
```

**Frontend** (terminal 2) — then open
<http://localhost:5500/?api=http://localhost:8000>:

```bash
cd frontend
python -m http.server 5500
```

Without `?api=…` the page uses the hosted Render URL (`DEFAULT_BACKEND_URL` in
`frontend/js/state.js`). The override only works on `localhost` / `127.0.0.1`.

**Without an API key** — try the UI against a canned response that includes a
real fenced code block, so you can watch the filter strip it:

```bash
python tools/mock_server.py        # then open http://127.0.0.1:8077
```

**Tests** (no API key needed):

```bash
cd backend
python tests/test_guard.py        # the code filter
python tests/test_completion.py   # AI suggestions
python tests/test_api.py          # chat, sign-in, sessions, request shape

cd ../frontend-tests              # needs Node.js and Google Chrome
npm ci
npm test
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Browser console: `Failed to fetch` | Backend asleep (free plan) or wrong `BACKEND_URL` | Wait ~60 s and retry; check the `/api/health` URL; re-check the const in `js/state.js` |
| Browser console: CORS error | `ALLOWED_ORIGINS` doesn't include your Vercel domain | Step 6 |
| Login page: `Google sign-in is not configured` | `REQUIRE_AUTH` is on but the Google settings are missing | Step 3b |
| Everyone is signed out after a pause | `SESSION_SECRET` is missing, so logins end when Render sleeps | Step 3b; `/api/health` shows `sessions_survive_restart` |
| Error bubble: `NVIDIA_API_KEY is not set` | Env var missing on Render | Render → Environment → add key → Save (redeploys) |
| Error bubble: `Upstream error: 401/403` | Invalid or expired NVIDIA key | Regenerate on build.nvidia.com, update on Render |
| Thinking panel never appears | The model didn't emit reasoning tokens for that prompt | Normal occasionally; keep `enable_thinking: true` (default) |
| First message very slow | Render free cold start | Normal after idle; upgrade plan or ping `/api/health` first |
| Changed env vars, no effect | Service didn't restart | Render redeploys on env save; check Events tab |

## Customization

- **Model / sampling:** env vars `MODEL`, `TEMPERATURE` (default 1), `TOP_P` (0.95),
  `MAX_TOKENS` (16384), `REASONING_BUDGET` (16384) — or edit the constants in
  `backend/main.py`. Any NIM chat model ID works.
- **Coach personality:** edit `SYSTEM_PROMPT` in `backend/main.py`.
- **Starter prompts:** `STARTERS` in `frontend/js/state.js`.
- **AI suggestions:** `COMPLETION_MODEL` and `COMPLETION_INSTRUCTIONS` env vars; prompts and
  examples in `backend/completion.py`.
- **Look & feel:** `frontend/styles.css` (dark theme variables at the top).
