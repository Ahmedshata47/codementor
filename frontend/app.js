/* CodeMentor frontend — plain JS, no build step.
   Streams Server-Sent Events from the FastAPI backend deployed on Render. */

// ── CONFIG ────────────────────────────────────────────────────────────────
// After deploying the backend on Render, replace the localhost URL with your
// Render URL, e.g. "https://codementor-api.onrender.com".
// Tip: you can also override it per visit with  ?api=https://your-render-url
const BACKEND_URL =
  new URLSearchParams(location.search).get("api") || "https://codementor-api.onrender.com";:8000";

const STORAGE_KEY = "codementor_history";

const STARTERS = [
  "How should I think about solving Two Sum?",
  "Which Python built-ins help me remove duplicates from a list?",
  "My nested loop is O(n²) — walk me through how to reason about making it faster",
];

// ── STATE ─────────────────────────────────────────────────────────────────
let history = [];      // [{role: "user"|"assistant", content}] — sent upstream
let controller = null; // AbortController for the in-flight request
let autoScroll = true;

// ── ELEMENTS ──────────────────────────────────────────────────────────────
const chat = document.getElementById("chat");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");
const stopBtn = document.getElementById("stop");
const newChatBtn = document.getElementById("newChat");

// ── MARKDOWN-LITE ─────────────────────────────────────────────────────────
// The backend strips fenced code before anything gets here, so we only need
// prose: paragraphs, bullets, numbered steps, headings, bold/italics, and
// `inline code` (built-in function names — the whole point of the app).
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function inlineMd(s) {
  return s
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}

function renderMarkdown(text) {
  const lines = escapeHtml(text).split("\n");
  const out = [];
  let list = null; // "ul" | "ol" | null
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { closeList(); continue; }
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (bullet) {
      if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; }
      out.push(`<li>${inlineMd(bullet[1])}</li>`);
    } else if (numbered) {
      if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; }
      out.push(`<li>${inlineMd(numbered[1])}</li>`);
    } else if (heading) {
      closeList();
      out.push(`<p class="md-h"><strong>${inlineMd(heading[1])}</strong></p>`);
    } else {
      closeList();
      out.push(`<p>${inlineMd(line)}</p>`);
    }
  }
  closeList();
  return out.join("");
}

// ── CHAT RENDERING ────────────────────────────────────────────────────────
function scrollBottom(force = false) {
  if (!force && !autoScroll) return;
  chat.scrollTop = chat.scrollHeight;
}
chat.addEventListener("scroll", () => {
  autoScroll = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
});

function showEmptyState() {
  chat.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "empty";
  const rule = document.createElement("div");
  rule.className = "empty-rule";
  rule.innerHTML =
    "🧭 I help you <strong>think</strong> through problems, name the right " +
    "<strong>built-in functions</strong>, and coach your logic — but I will " +
    "<strong>never write code for you</strong>. That's the deal.";
  const cards = document.createElement("div");
  cards.className = "starters";
  STARTERS.forEach((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "starter";
    b.textContent = s;
    b.onclick = () => { input.value = s; send(); };
    cards.appendChild(b);
  });
  wrap.append(rule, cards);
  chat.appendChild(wrap);
}

function addUserBubble(text) {
  const empty = chat.querySelector(".empty");
  if (empty) empty.remove();
  const row = document.createElement("div");
  row.className = "msg user";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.innerHTML = renderMarkdown(text);
  row.appendChild(bubble);
  chat.appendChild(row);
  scrollBottom(true);
}

function addMentorBubble() {
  const row = document.createElement("div");
  row.className = "msg mentor";
  const bubble = document.createElement("div");
  bubble.className = "bubble streaming";

  const details = document.createElement("details");
  details.className = "thinking";
  details.hidden = true; // shown only if the model actually reasons
  details.innerHTML =
    '<summary>🧠 How the model reasoned <span class="thin-note">(code-filtered too)</span></summary>';
  const thinkBody = document.createElement("div");
  thinkBody.className = "think-body";
  details.appendChild(thinkBody);

  const body = document.createElement("div");
  body.className = "answer";
  body.innerHTML = '<span class="cursor"></span>';

  bubble.append(details, body);
  row.appendChild(bubble);
  chat.appendChild(row);
  scrollBottom(true);
  return { row, bubble, details, thinkBody, body, errored: false };
}

function appendError(parts, message) {
  parts.errored = true;
  const div = document.createElement("div");
  div.className = "error";
  div.textContent = "⚠️ " + message;
  parts.bubble.appendChild(div);
}

function setStreaming(on) {
  sendBtn.disabled = on;
  stopBtn.classList.toggle("hidden", !on);
  if (!on) input.focus();
}

// ── PERSISTENCE ───────────────────────────────────────────────────────────
function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(-40))); }
  catch (_) {}
}
function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (Array.isArray(arr)) {
      history = arr.filter(
        (m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string"
      );
    }
  } catch (_) { history = []; }
}

function restore() {
  load();
  if (!history.length) { showEmptyState(); return; }
  for (const m of history) {
    if (m.role === "user") {
      addUserBubble(m.content);
    } else {
      const parts = addMentorBubble();
      parts.details.remove(); // reasoning isn't persisted
      parts.body.innerHTML = renderMarkdown(m.content);
      parts.bubble.classList.remove("streaming");
    }
  }
  scrollBottom(true);
}

// ── SEND + SSE STREAM ─────────────────────────────────────────────────────
async function send() {
  const text = input.value.trim();
  if (!text || controller) return;
  input.value = "";
  autoResize();

  history.push({ role: "user", content: text });
  addUserBubble(text);

  const parts = addMentorBubble();
  controller = new AbortController();
  setStreaming(true);
  let content = "", reasoning = "";

  const finalize = () => {
    parts.bubble.classList.remove("streaming");
    const cur = parts.body.querySelector(".cursor");
    if (cur) cur.remove();
    if (!content && !reasoning && !parts.errored) {
      parts.body.textContent = "(empty response)";
    }
    history.push({ role: "assistant", content: content || "(empty response)" });
    save();
  };

  try {
    const res = await fetch(BACKEND_URL + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
      signal: controller.signal,
    });

    if (!res.ok) {
      let msg = "Backend returned HTTP " + res.status;
      try {
        const j = await res.json();
        if (j && j.detail) msg = j.detail;
      } catch (_) {}
      throw new Error(msg);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    const handleEvent = (ev) => {
      if (ev.type === "reasoning") {
        reasoning += ev.text;
        parts.details.hidden = false;
        parts.details.open = true;
        parts.thinkBody.textContent = reasoning;
        parts.thinkBody.scrollTop = parts.thinkBody.scrollHeight;
        scrollBottom();
      } else if (ev.type === "content") {
        content += ev.text;
        parts.body.innerHTML = renderMarkdown(content) + '<span class="cursor"></span>';
        scrollBottom();
      } else if (ev.type === "error") {
        appendError(parts, ev.message);
      }
      // "done" needs no UI change — finalize() runs in the finally block
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!frame.startsWith("data:")) continue;
        try { handleEvent(JSON.parse(frame.slice(5))); } catch (_) {}
      }
    }
  } catch (err) {
    if (err.name === "AbortError") {
      parts.body.innerHTML += '<p class="stopped"><em>— stopped —</em></p>';
    } else {
      appendError(parts, err.message);
    }
  } finally {
    finalize();
    setStreaming(false);
    controller = null;
  }
}

// ── INPUT WIRING ──────────────────────────────────────────────────────────
function autoResize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
}
input.addEventListener("input", autoResize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
sendBtn.onclick = send;
stopBtn.onclick = () => controller && controller.abort();
newChatBtn.onclick = () => {
  if (controller) controller.abort();
  history = [];
  save();
  showEmptyState();
};

restore();
autoResize();
