/* CodeMentor frontend — plain JS, no build step.
   Streams Server-Sent Events from the FastAPI backend deployed on Render. */

// ── CONFIG ────────────────────────────────────────────────────────────────
// After deploying the backend on Render, replace the localhost URL with your
// Render URL, e.g. "https://codementor-api.onrender.com".
// Tip: you can also override it per visit with  ?api=https://your-render-url
const BACKEND_URL =
  new URLSearchParams(location.search).get("api") || "https://codementor-api-2ors.onrender.com";

const STORAGE_KEY = "codementor_conversations_v1";
const ACTIVE_KEY = "codementor_active";
const LEGACY_KEY = "codementor_history";

const STARTERS = [
  "How should I think about solving Two Sum?",
  "Which Python built-ins help me remove duplicates from a list?",
  "My nested loop is O(n²) — walk me through how to reason about making it faster",
];

// ── STATE ─────────────────────────────────────────────────────────────────
let conversations = [];
let currentId = null;
let history = [];
let controller = null;
let autoScroll = true;

// ── ELEMENTS ──────────────────────────────────────────────────────────────
const chat = document.getElementById("chat");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");
const stopBtn = document.getElementById("stop");
const newChatBtn = document.getElementById("newChat");
const newChatTopBtn = document.getElementById("newChatTop");
const sidebar = document.getElementById("sidebar");
const sidebarToggle = document.getElementById("sidebarToggle");
const scrim = document.getElementById("scrim");
const historyList = document.getElementById("historyList");
const chatTitle = document.getElementById("chatTitle");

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
  let list = null;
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
  const credit = document.createElement("p");
  credit.className = "empty-credit";
  credit.innerHTML = "Built by <strong>Ahmed Shata</strong> · Head of AI at IEEE CS";
  wrap.append(rule, cards, credit);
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
  details.hidden = true;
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

// ── CONVERSATION STORAGE ──────────────────────────────────────────────────
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function titleFrom(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "New chat";
  return clean.length > 46 ? clean.slice(0, 46).replace(/\s+\S*$/, "") + "…" : clean;
}

function normalizeMessages(arr) {
  return (Array.isArray(arr) ? arr : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content }));
}

function sortedConversations() {
  return [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
}

function currentConversation() {
  return conversations.find((c) => c.id === currentId) || null;
}

function saveStore() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sortedConversations().slice(0, 50)));
    if (currentId) localStorage.setItem(ACTIVE_KEY, currentId);
    else localStorage.removeItem(ACTIVE_KEY);
  } catch (_) {}
  renderHistory();
}

function load() {
  let raw = [];
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch (_) {
    raw = [];
  }

  conversations = (Array.isArray(raw) ? raw : [])
    .map((c) => {
      if (!c || typeof c !== "object") return null;
      const messages = normalizeMessages(c.messages);
      if (!messages.length) return null;
      return {
        id: typeof c.id === "string" && c.id ? c.id : uid(),
        title: typeof c.title === "string" && c.title.trim() ? c.title : titleFrom(messages[0].content),
        messages,
        createdAt: Number(c.createdAt) || Date.now(),
        updatedAt: Number(c.updatedAt) || Date.now(),
      };
    })
    .filter(Boolean);

  if (!conversations.length) {
    let legacy = [];
    try {
      legacy = normalizeMessages(JSON.parse(localStorage.getItem(LEGACY_KEY) || "[]"));
    } catch (_) {
      legacy = [];
    }
    if (legacy.length) {
      conversations.push({
        id: uid(),
        title: titleFrom(legacy[0].content),
        messages: legacy,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
  }
}

function renderHistory() {
  historyList.innerHTML = "";
  const items = sortedConversations();

  if (!items.length) {
    const p = document.createElement("p");
    p.className = "history-empty";
    p.textContent = "Your chats will appear here.";
    historyList.appendChild(p);
    return;
  }

  for (const convo of items) {
    const row = document.createElement("div");
    row.className = "history-row" + (convo.id === currentId ? " active" : "");

    const open = document.createElement("button");
    open.type = "button";
    open.className = "history-open";
    open.title = convo.title || "Untitled chat";
    open.textContent = convo.title || "Untitled chat";
    open.onclick = () => openConversation(convo.id);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "history-delete";
    del.setAttribute("aria-label", "Delete chat");
    del.title = "Delete chat";
    del.textContent = "×";
    del.onclick = (e) => {
      e.stopPropagation();
      deleteConversation(convo.id);
    };

    row.append(open, del);
    historyList.appendChild(row);
  }
}

function openConversation(id) {
  const convo = conversations.find((c) => c.id === id);
  if (!convo) return;
  if (controller) controller.abort();
  currentId = id;
  history = convo.messages;
  chatTitle.textContent = convo.title || "New chat";
  renderConversation();
  saveStore();
  closeSidebar();
}

function renderConversation() {
  chat.innerHTML = "";
  if (!history.length) {
    showEmptyState();
    return;
  }
  for (const m of history) {
    if (m.role === "user") {
      addUserBubble(m.content);
    } else {
      const parts = addMentorBubble();
      parts.details.remove();
      parts.body.innerHTML = renderMarkdown(m.content);
      parts.bubble.classList.remove("streaming");
    }
  }
  scrollBottom(true);
}

function deleteConversation(id) {
  const wasActive = currentId === id;
  conversations = conversations.filter((c) => c.id !== id);

  if (!wasActive) {
    saveStore();
    return;
  }

  if (controller) controller.abort();
  currentId = null;
  history = [];
  const next = sortedConversations()[0];
  if (next) {
    openConversation(next.id);
  } else {
    chatTitle.textContent = "New chat";
    showEmptyState();
    saveStore();
  }
}

function startNewChat() {
  if (controller) controller.abort();
  currentId = null;
  history = [];
  chatTitle.textContent = "New chat";
  showEmptyState();
  saveStore();
  closeSidebar();
  input.focus();
}

function openSidebar() {
  sidebar.classList.add("open");
  scrim.classList.add("show");
}

function closeSidebar() {
  sidebar.classList.remove("open");
  scrim.classList.remove("show");
}

// ── SEND + SSE STREAM ─────────────────────────────────────────────────────
async function send() {
  const text = input.value.trim();
  if (!text || controller) return;
  input.value = "";
  autoResize();

  let convo = currentConversation();
  if (!convo) {
    convo = {
      id: uid(),
      title: titleFrom(text),
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    conversations.push(convo);
    currentId = convo.id;
  } else if (!convo.title) {
    convo.title = titleFrom(text);
  }

  const convoId = convo.id;
  convo.messages.push({ role: "user", content: text });
  convo.updatedAt = Date.now();
  history = convo.messages;
  chatTitle.textContent = convo.title;
  addUserBubble(text);
  saveStore();

  const parts = addMentorBubble();
  const localController = new AbortController();
  controller = localController;
  setStreaming(true);
  let content = "", reasoning = "";

  const finalize = () => {
    parts.bubble.classList.remove("streaming");
    const cur = parts.body.querySelector(".cursor");
    if (cur) cur.remove();
    if (!content && !reasoning && !parts.errored) {
      parts.body.textContent = "(empty response)";
    }
    const target = conversations.find((c) => c.id === convoId);
    if (target) {
      target.messages.push({ role: "assistant", content: content || "(empty response)" });
      target.updatedAt = Date.now();
      if (currentId === convoId) history = target.messages;
    }
    saveStore();
  };

  try {
    const res = await fetch(BACKEND_URL + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: convo.messages }),
      signal: localController.signal,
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
    if (controller === localController) {
      setStreaming(false);
      controller = null;
    }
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
newChatBtn.onclick = startNewChat;
newChatTopBtn.onclick = startNewChat;
sidebarToggle.onclick = () => {
  if (sidebar.classList.contains("open")) closeSidebar();
  else openSidebar();
};
scrim.onclick = closeSidebar;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSidebar();
});

function restore() {
  load();
  renderHistory();
  let lastId = null;
  try { lastId = localStorage.getItem(ACTIVE_KEY); } catch (_) {}
  const target = conversations.find((c) => c.id === lastId) || sortedConversations()[0];
  if (target) openConversation(target.id);
  else startNewChat();
}

restore();
autoResize();
