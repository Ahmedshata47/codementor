# CodeMentor

Official programming coaching platform for the **IEEE Computer Society MNU Student Chapter**.

CodeMentor helps students think through programming problems, learn the right built-in tools, and practice coding in a guided environment — without giving full code solutions.

![CodeMentor home](docs/screenshots/02-home.png)

## Website Documentation
- Full visual documentation: [docs/WEBSITE_DOCUMENTATION.md](docs/WEBSITE_DOCUMENTATION.md)

## What the website includes
- **AI coaching chat** for step-by-step problem solving (no full code answers).
- **Code Practice lab** for Python, Dart, Flutter, and C#.
- **Google sign-in + allowlist** access control.
- **GitHub export** for pushing practice files.
- **Responsive IEEE CS MNU branded UI** for desktop and mobile.

Powered by NVIDIA NIM (`nvidia/nemotron-3.5-lightning-30b-a3b` backend-configurable), deployed with **FastAPI on Render** (backend) and a static frontend on **Vercel**.

## How the "never any code" promise is enforced (3 layers)

| Layer | Where | What it does |
| --- | --- | --- |
| 1. Strict system prompt | `backend/main.py` | The model is told to coach, name built-ins, describe bugs in words, and refuse requests for code — including pseudo-code and "just an example". |
| 2. Streaming code filter | `backend/guard.py` | `CodeFenceFilter` runs on the token stream itself: fenced ``` blocks (even split across chunks, even unterminated) are stripped and replaced with a note. The reasoning/"thinking" stream is filtered too. |
| 3. Secret key | Render env vars | `NVIDIA_API_KEY` lives only server-side; the browser talks to your backend, never to NVIDIA directly. |

Naming built-ins in inline backticks (`enumerate()`, `dict.get()`) is allowed
on purpose — that's the product. What's stripped is runnable code.

## Project structure

```
codementor/
├── render.yaml              # Render Blueprint: auto-creates the backend service
├── .gitignore
├── backend/                 # deployed on Render
│   ├── main.py              # FastAPI app, NVIDIA streaming, system prompt
│   ├── guard.py             # the streaming no-code filter
│   ├── requirements.txt
│   └── tests/
│       ├── test_guard.py    # 10 filter unit tests
│       └── test_api.py      # API smoke test with a mocked model stream
├── frontend/                # deployed on Vercel (static, no build step)
│   ├── index.html
│   ├── styles.css
│   └── app.js               # SSE streaming, thinking panel, markdown-lite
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
3. Because `NVIDIA_API_KEY` is marked `sync: false`, Render asks you for it —
   paste the `nvapi-…` key there.
4. Click **Apply** / **Deploy** and wait for the service to go **Live** (a few
   minutes on the free plan).
5. Note your URL, e.g. `https://codementor-api.onrender.com`, and test it:

   ```
   https://codementor-api.onrender.com/api/health
   ```

   Expected: `{"status":"ok","model":"nvidia/nemotron-3.5-lightning-30b-a3b","api_key_set":true}`

   Bonus: `https://codementor-api.onrender.com/docs` is a live Swagger UI.

> **Free-plan note:** Render sleeps the service after ~15 minutes idle. The
> first message after a nap takes ~30–60 s (cold start); later replies are fast.

## Step 4 — Point the frontend at your backend

In `frontend/app.js`, update `DEFAULT_BACKEND_URL` to your Render URL:

```js
const DEFAULT_BACKEND_URL = "https://codementor-api.onrender.com";
```

Commit and push:

```bash
git add frontend/app.js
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
export NVIDIA_API_KEY=nvapi-…                        # Windows: set NVIDIA_API_KEY=nvapi-…
python -m uvicorn main:app --reload --port 8000
```

**Frontend** (terminal 2) — then open <http://localhost:5500>:

```bash
cd frontend
python -m http.server 5500
```

By default the frontend points at the hosted Render URL (`DEFAULT_BACKEND_URL`
in `frontend/app.js`). On `localhost` / `127.0.0.1` only, you can override the
backend per visit with `http://localhost:5500/?api=http://localhost:8000`
(this override is ignored on deployed origins for security).

**Without an API key** — try the UI against a canned response that includes a
real fenced code block, so you can watch the filter strip it:

```bash
python tools/mock_server.py        # then open http://127.0.0.1:8077
```

**Tests** (no API key needed):

```bash
cd backend
python tests/test_guard.py    # 10 filter tests incl. split-chunk + random chunking
python tests/test_api.py      # SSE pipeline, code stripped, request shape
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Browser console: `Failed to fetch` | Backend asleep (free plan) or wrong `BACKEND_URL` | Wait ~60 s and retry; check the `/api/health` URL; re-check the const in `app.js` |
| Browser console: CORS error | `ALLOWED_ORIGINS` doesn't include your Vercel domain | Step 6 |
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
- **Starter prompts:** `STARTERS` in `frontend/app.js`.
- **Look & feel:** `frontend/styles.css` (dark theme variables at the top).
