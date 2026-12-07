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
const GH_SESSION_KEY = "codementor_gh_session";
const GH_PENDING_KEY = "codementor_practice_pending";
const GH_REPO_KEY = "codementor_gh_repo";
const GH_FILE_KEY = "codementor_gh_file_";
const APP_SESSION_KEY = "codementor_app_session";
const PRACTICE_HINTS_KEY = "codementor_practice_hints";
const GHOST_MODE_KEY = "codementor_ghost_mode";
const GHOST_RULES_KEY = "codementor_ghost_rules";
const PYTHON_MODE_KEY = "codementor_python_mode";
const NB_DRAFT_KEY = "codementor_nb_draft_v1";
const PISTON_URL = window.CODEMENTOR_PISTON_URL || "https://emkc.org/api/v2/piston/execute";

const STARTERS = [
  "How should I think about solving Two Sum?",
  "Which Python built-ins help me remove duplicates from a list?",
  "My nested loop is O(n²) — walk me through how to reason about making it faster",
];

const PRACTICE_STARTER = `# Your Python runs locally in this browser.
# Press Run (or Ctrl+Enter) to execute.
# input() opens a browser prompt when the code needs it.

name = input("name: ")
age = int(input("age: "))
print(f"Hello, {name}! Next year you will be {age + 1}.")
`;

const PRACTICE_INPUT_STARTER = "Alice\n42";

const PRACTICE_STARTERS = {
  python: PRACTICE_STARTER,
  dart: `void main() {
  print('Hello from Dart!');
}
`,
  flutter: `import 'package:flutter/material.dart';

void main() => runApp(
      const MaterialApp(
        home: Scaffold(
          body: Center(child: Text('Hello from Flutter')),
        ),
      ),
    );
`,
  csharp: `using System;

class Program
{
    static void Main()
    {
        Console.Write("name: ");
        string name = Console.ReadLine();
        Console.WriteLine("Hello, " + name + "!");
    }
}
`,
};

const PRACTICE_INTROS = {
  python: "Write, run, and test your Python code in a focused practice space.",
  dart: "Write and run Dart code with a clean, guided coding workspace.",
  flutter: "Build and preview Flutter UI right inside CodeMentor.",
  csharp: "Practice C# with a simple, ready-to-run coding workspace.",
};

const DART_SDK_PACKAGES = new Set([
  "flutter",
  "flutter_test",
  "flutter_driver",
  "flutter_localizations",
  "flutter_web_plugins",
  "integration_test",
  "sky_engine",
]);

const PRACTICE_NOTES = {
  python: "Python practice environment",
  dart: "Dart practice environment",
  flutter: "Flutter practice environment",
  csharp: "C# practice environment",
};

const DART_WASM_VERSION = "0.7.0";
const DART_WASM_SCRIPT =
  "https://cdn.jsdelivr.net/npm/@live-codes/dart-wasm@" +
  DART_WASM_VERSION +
  "/dist/dart-wasm.iife.js";
const DART_WASM_BASE =
  "https://cdn.jsdelivr.net/npm/@live-codes/dart-wasm@" +
  DART_WASM_VERSION +
  "/dist/";

// ── STATE ─────────────────────────────────────────────────────────────────
let conversations = [];
let currentId = null;
let history = [];
let controller = null;
let autoScroll = true;
let practiceWorker = null;
let practiceRunId = 0;
let practiceBusy = false;
let practiceLang = "python";
let practiceArgs = "";
const practiceDrafts = {
  python: PRACTICE_STARTER,
  dart: PRACTICE_STARTERS.dart,
  flutter: PRACTICE_STARTERS.flutter,
};
let dartWasmPromise = null;
const dartPads = { dart: null, flutter: null };
let ghSession = null;
let ghLogin = "";
try {
  ghSession = sessionStorage.getItem(GH_SESSION_KEY);
} catch (_) {}
let authConfig = { google_client_id: "", require_auth: false };
let appSession = null;
try {
  appSession = localStorage.getItem(APP_SESSION_KEY);
} catch (_) {}
let csharpAbort = null;
let pythonMode = (() => {
  try { return localStorage.getItem(PYTHON_MODE_KEY) === "notebook" ? "notebook" : "editor"; } catch (_) { return "editor"; }
})();
let nbCellSeq = 1;
let nbExecCount = 0;
let nbRunningCellId = null;
let nbRunQueue = [];
let nbCells = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(NB_DRAFT_KEY) || "null");
    if (Array.isArray(saved) && saved.length) {
      return saved.map((c, idx) => ({
        id: String(c.id || "nb-saved-" + idx),
        code: String(c.code || ""),
        exec: typeof c.exec === "number" ? c.exec : null,
        text: String(c.text || ""),
        isError: Boolean(c.isError),
        images: Array.isArray(c.images) ? c.images : [],
      }));
    }
  } catch (_) {}
  return [
    {
      id: "nb-1",
      code: "nums = [1, 2, 3, 4]\nsquares = [n ** 2 for n in nums]\nsquares",
      exec: null,
      text: "",
      isError: false,
      images: [],
    },
    {
      id: "nb-2",
      code: "print(\"Total:\", sum(squares))",
      exec: null,
      text: "",
      isError: false,
      images: [],
    },
  ];
})();

function saveNbDraft() {
  const minimal = nbCells.map((c) => ({
    id: c.id,
    code: c.code,
    exec: c.exec,
    text: c.text,
    isError: c.isError,
  }));
  try {
    localStorage.setItem(NB_DRAFT_KEY, JSON.stringify(minimal));
  } catch (_) {}
}
const practiceStdinSAB =
  typeof SharedArrayBuffer !== "undefined" &&
  typeof crossOriginIsolated !== "undefined" &&
  crossOriginIsolated
    ? new SharedArrayBuffer(8 + 65536)
    : null;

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
const practiceDialog = document.getElementById("practiceDialog");
const practiceOpen = document.getElementById("practiceOpen");
const practiceClose = document.getElementById("practiceClose");
const practiceCode = document.getElementById("practiceCode");
const practicePkgLog = document.getElementById("practicePkgLog");
const practiceOutput = document.getElementById("practiceOutput");
const practicePlots = document.getElementById("practicePlots");
const practiceState = document.getElementById("practiceState");
const practiceRun = document.getElementById("practiceRun");
const practiceReset = document.getElementById("practiceReset");
const practiceStop = document.getElementById("practiceStop");
const practiceFoot = document.getElementById("practiceFoot");
const practiceNote = document.getElementById("practiceNote");
const practiceOutputLabel = document.getElementById("practiceOutputLabel");
const practicePreview = document.getElementById("practicePreview");
const practiceSandbox = document.getElementById("practiceSandbox");
const practiceLangs = Array.from(document.querySelectorAll(".practice-lang"));
const pythonModeSwitch = document.getElementById("pythonModeSwitch");
const pythonModeBtns = Array.from(document.querySelectorAll("[data-py-mode]"));
const practiceNotebook = document.getElementById("practiceNotebook");
const nbAddCellBtn = document.getElementById("nbAddCell");
const nbRunAllBtn = document.getElementById("nbRunAll");
const nbRestartBtn = document.getElementById("nbRestart");
const nbClearOutputsBtn = document.getElementById("nbClearOutputs");
const nbStopBtn = document.getElementById("nbStop");
const notebookState = document.getElementById("notebookState");
const notebookNotice = document.getElementById("notebookNotice");
const notebookCellsEl = document.getElementById("notebookCells");
const practiceGitHub = document.getElementById("practiceGitHub");
const practicePush = document.getElementById("practicePush");
const practiceHintsToggle = document.getElementById("practiceHintsToggle");
const practiceRulesBtn = document.getElementById("practiceRulesBtn");
const practiceRulesPanel = document.getElementById("practiceRulesPanel");
const ghostModeSelect = document.getElementById("ghostModeSelect");
const ghostInstructionsInput = document.getElementById("ghostInstructionsInput");
const ghostRulesReset = document.getElementById("ghostRulesReset");
const practiceSuggest = document.getElementById("practiceSuggest");
const practiceGhost = document.getElementById("practiceGhost");
const practiceGhostInner = document.getElementById("practiceGhostInner");
const practiceGhostPrefix = document.getElementById("practiceGhostPrefix");
const practiceGhostSuffix = document.getElementById("practiceGhostSuffix");
const loginGate = document.getElementById("loginGate");
const loginWait = document.getElementById("loginWait");
const loginError = document.getElementById("loginError");
const userEmail = document.getElementById("userEmail");
const signOutBtn = document.getElementById("signOut");

const practiceBody = practiceDialog.querySelector(".practice-body");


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
  const hero = document.createElement("div");
  hero.className = "empty-hero";
  hero.innerHTML =
    '<p class="hero-kicker">IEEE Computer Society &bull; MNU Student Chapter</p>' +
    '<h2 class="hero-title">Code like a <span class="hero-accent">thinker</span>.</h2>' +
    '<p class="hero-sub">I help you break problems down, name the right built-in tools, and coach your logic &mdash; but I will never write the code for you. That is the deal.</p>' +
    '<div class="hero-pills">' +
      '<span class="pill">Coaching only</span>' +
      '<span class="pill">Built-ins &amp; logic</span>' +
      '<span class="pill pill-accent">No code answers</span>' +
    '</div>';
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
  credit.innerHTML = 'Built by <strong>Ahmed Shata</strong> &bull; Head of AI at IEEE CS MNU';
  wrap.append(hero, cards, credit);
  chat.appendChild(wrap);
}

function addUserBubble(text, index) {
  const empty = chat.querySelector(".empty");
  if (empty) empty.remove();
  const row = document.createElement("div");
  row.className = "msg user";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.innerHTML = renderMarkdown(text);

  if (typeof index === "number") {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    actions.appendChild(actionButton("Edit", () => beginEdit(index, bubble)));
    bubble.appendChild(actions);
  }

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

  const status = document.createElement("div");
  status.className = "cold-start";
  status.hidden = true;
  const wakeDot = document.createElement("span");
  wakeDot.className = "wake-dot";
  const statusText = document.createElement("span");
  statusText.className = "cold-text";
  statusText.textContent = "Waking the coach…";
  const statusNote = document.createElement("span");
  statusNote.className = "cold-note";
  statusNote.textContent = "Free hosting sleeps after idle, so this can take up to a minute.";
  status.append(wakeDot, statusText, statusNote);

  bubble.append(details, body, status);
  row.appendChild(bubble);
  chat.appendChild(row);
  scrollBottom(true);
  return { row, bubble, details, thinkBody, body, status, statusText, actions: null, errored: false };
}

function appendError(parts, message, onRetry) {
  parts.errored = true;
  const div = document.createElement("div");
  div.className = "error";
  const text = document.createElement("span");
  text.className = "error-text";
  text.textContent = "⚠️ " + message;
  div.appendChild(text);
  if (onRetry) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "error-retry";
    retry.textContent = "Retry";
    retry.onclick = () => { if (!controller) onRetry(); };
    div.appendChild(retry);
  }
  parts.bubble.appendChild(div);
}

function actionButton(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "msg-action";
  button.textContent = label;
  button.onclick = onClick;
  return button;
}

function attachMentorActions(parts, index) {
  if (parts.actions) return;
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  actions.appendChild(actionButton("Regenerate", () => regenerateMessage(index)));
  parts.bubble.appendChild(actions);
  parts.actions = actions;
}

function beginEdit(index, bubble) {
  if (controller) return;
  const convo = currentConversation();
  const message = convo && convo.messages[index];
  if (!message || message.role !== "user") return;

  bubble.innerHTML = "";
  const editor = document.createElement("textarea");
  editor.className = "edit-input";
  editor.value = message.content;
  editor.rows = 2;

  const actions = document.createElement("div");
  actions.className = "msg-actions";
  const save = actionButton("Save & resend", () => commitEdit(index, editor.value));
  save.classList.add("primary-action");
  const cancel = actionButton("Cancel", () => renderConversation());
  actions.append(save, cancel);

  bubble.append(editor, actions);
  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
  editor.addEventListener("input", () => {
    editor.style.height = "auto";
    editor.style.height = Math.min(editor.scrollHeight, 160) + "px";
  });
}

function commitEdit(index, text) {
  const clean = text.trim();
  if (!clean || controller) return;
  const convo = currentConversation();
  if (!convo || !convo.messages[index] || convo.messages[index].role !== "user") return;

  convo.messages.splice(index);
  if (index === 0) convo.title = titleFrom(clean);
  convo.updatedAt = Date.now();
  history = convo.messages;
  chatTitle.textContent = convo.title || "New chat";
  saveStore();
  renderConversation();
  input.value = clean;
  send();
}

function regenerateMessage(index) {
  if (controller) return;
  const convo = currentConversation();
  const message = convo && convo.messages[index];
  if (!message || message.role !== "assistant") return;

  convo.messages.splice(index);
  convo.updatedAt = Date.now();
  history = convo.messages;
  saveStore();
  renderConversation();
  streamAssistant(convo);
}

function retryConversation(convoId) {
  if (controller) return;
  const convo = conversations.find((c) => c.id === convoId);
  if (!convo || !convo.messages.length) return;

  if (convo.messages[convo.messages.length - 1].role === "assistant") {
    convo.messages.pop();
  }
  convo.updatedAt = Date.now();
  currentId = convo.id;
  history = convo.messages;
  chatTitle.textContent = convo.title || "New chat";
  saveStore();
  renderConversation();
  streamAssistant(convo);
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
  history.forEach((m, index) => {
    if (m.role === "user") {
      addUserBubble(m.content, index);
    } else {
      const parts = addMentorBubble();
      parts.details.remove();
      parts.body.innerHTML = renderMarkdown(m.content);
      parts.bubble.classList.remove("streaming");
      if (index === history.length - 1) attachMentorActions(parts, index);
    }
  });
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

function clearPracticeOutput(text = "") {
  if (practicePkgLog) {
    practicePkgLog.textContent = "";
    practicePkgLog.classList.add("hidden");
  }
  practiceOutput.textContent = text;
  practiceOutput.classList.remove("has-error", "hidden");
  if (practicePlots) {
    practicePlots.innerHTML = "";
    practicePlots.classList.add("hidden");
  }
  const scrollWrap = practiceOutput.parentElement;
  if (scrollWrap) scrollWrap.scrollTop = 0;
}

function writePracticePkgLog(text) {
  if (!practicePkgLog || !text) return;
  practicePkgLog.classList.remove("hidden");
  practicePkgLog.textContent += text;
  const scrollWrap = practiceOutput.parentElement;
  if (scrollWrap) scrollWrap.scrollTop = scrollWrap.scrollHeight;
}

function writePracticeOutput(text, kind) {
  practiceOutput.classList.remove("hidden");
  practiceOutput.textContent += text;
  if (kind === "error") practiceOutput.classList.add("has-error");
  const scrollWrap = practiceOutput.parentElement;
  if (scrollWrap) scrollWrap.scrollTop = scrollWrap.scrollHeight;
}

function appendPlotImage(container, dataUrl) {
  if (!container || !dataUrl) return;
  const img = document.createElement("img");
  img.className = "practice-plot-img";
  img.alt = "Python plot output";
  img.src = dataUrl;
  container.appendChild(img);
  container.classList.remove("hidden");
}

function setPracticeState(text, tone) {
  practiceState.textContent = text;
  practiceState.classList.toggle("is-busy", tone === "busy");
  practiceState.classList.toggle("is-error", tone === "error");
  if (notebookState) {
    notebookState.textContent = text;
    notebookState.classList.toggle("is-busy", tone === "busy");
    notebookState.classList.toggle("is-error", tone === "error");
  }
}

function setPracticeBusy(on) {
  practiceBusy = on;
  const isNb = practiceLang === "python" && pythonMode === "notebook";
  if (practiceRun) practiceRun.disabled = on;
  if (practiceStop) practiceStop.classList.toggle("hidden", !on || isNb);
  if (nbStopBtn) nbStopBtn.classList.toggle("hidden", !on || !isNb);
  practiceCode.readOnly = on;
  if (nbRunAllBtn) nbRunAllBtn.disabled = on;
  if (nbRestartBtn) nbRestartBtn.disabled = on;
  if (notebookCellsEl) {
    notebookCellsEl.querySelectorAll(".nb-run-btn").forEach((btn) => {
      btn.disabled = on;
    });
  }
}



function csharpUsesStdin(code) {
  return /\bConsole\s*\.\s*(ReadLine|ReadKey|Read)\s*\(/.test(String(code));
}

function codeUsesStdin(lang, code) {
  if (lang === "python") return /\binput\s*\(/.test(String(code));
  if (lang === "csharp") return csharpUsesStdin(code);
  return false;
}

function countPythonInputCalls(code) {
  let count = 0;
  for (const raw of String(code).split("\n")) {
    // Ignore comments so lines like "# input() opens a prompt" don't count.
    const line = raw.replace(/#.*$/, "");
    count += (line.match(/\binput\s*\(/g) || []).length;
  }
  return count;
}

// Fallback for pages without SharedArrayBuffer (no cross-origin isolation):
// a worker cannot call window.prompt, and its stdin read() is synchronous, so
// the only way to feed input() is to collect the lines up front — the same
// approach the C# runner already uses.
function collectPromptStdin(code) {
  const count = countPythonInputCalls(code);
  if (count <= 0) return "";
  const max = Math.min(20, count);
  const lines = [];
  for (let i = 0; i < max; i++) {
    const label = i === 0
      ? "Python input (Cancel to end input)"
      : "Python input line " + (i + 1) + " (Cancel to end input)";
    const value = window.prompt(label);
    if (value === null) break;
    lines.push(String(value));
    writePracticeOutput(String(value) + "\n", "out");
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

function answerPracticePrompt(promptText) {
  if (!practiceStdinSAB) return;
  const header = new Int32Array(practiceStdinSAB, 0, 2);
  const payload = new Uint8Array(practiceStdinSAB, 8);
  const value = window.prompt(promptText || "Python input (Cancel to end input)");
  const atEof = value === null;
  const line = atEof ? "" : value;
  const bytes = new TextEncoder().encode(atEof ? "" : line + "\n");
  if (bytes.length) payload.set(bytes.subarray(0, payload.length));
  if (!atEof) writePracticeOutput(line + "\n", "out");
  Atomics.store(header, 1, Math.min(bytes.length, payload.length));
  Atomics.store(header, 0, 2);
  Atomics.notify(header, 0);
}

function handlePracticeMessage(msg) {
  if (!msg) return;
  if (msg.type === "reset-done") {
    setPracticeState("Kernel restarted", "ok");
    return;
  }
  if (msg.type === "complete") {
    pythonRuntimeInitialized = true;
    const worker = practiceWorker;
    if (worker && worker.__codementorSuggestReq === msg.id) {
      suggestDynamicItems = Array.isArray(msg.items) ? msg.items : [];
      suggestDynamicKey = worker.__codementorSuggestKey || "";
      const target = worker.__codementorSuggestTarget || activeSuggestInput || practiceCode;
      if (practiceLang === "python" && practiceHintsEnabled && target && !target.readOnly && target.selectionStart === target.selectionEnd) {
        const fullBefore = getCodeContextBeforeCaret(target, target.selectionStart);
        const ctx = resolveCompletionContext(fullBefore, fullBefore.length, "python");
        const currentKey = `${ctx.mode}|${ctx.expr || ""}|${ctx.prefix || ""}|${target === practiceCode ? "code" : "nb"}`;
        if (currentKey === suggestDynamicKey) {
          const staticItems = filterCompletionItems(ctx.pool, ctx.prefix, ctx.allowEmpty || String(ctx.prefix||"").length > 0);
          const items = mergeSuggestItems(staticItems, suggestDynamicItems);
          if (items.length) {
            suggestIndex = 0;
            renderSuggest(items, ctx.prefix.length, target);
          }
        }
      }
    }
    return;
  }
  if (msg.id !== practiceRunId) return;

  if (nbRunningCellId) {
    const cell = nbCells.find((c) => c.id === nbRunningCellId);
    if (msg.type === "status") {
      setPracticeState(msg.message, "busy");
    } else if (msg.type === "running") {
      setPracticeState("Running cell…", "busy");
    } else if (msg.type === "pkglog" && cell) {
      cell.pkgLog = (cell.pkgLog || "") + msg.text;
      updateNotebookCellOutput(cell);
    } else if (msg.type === "stdout" && cell) {
      cell.text += msg.text;
      updateNotebookCellOutput(cell);
    } else if (msg.type === "stderr" && cell) {
      cell.text += msg.text;
      cell.isError = true;
      updateNotebookCellOutput(cell);
    } else if (msg.type === "image" && cell) {
      cell.images.push(msg.dataUrl);
      updateNotebookCellOutput(cell);
    } else if (msg.type === "prompt") {
      answerPracticePrompt(msg.text);
    } else if (msg.type === "done" || msg.type === "exited" || msg.type === "error") {
      pythonRuntimeInitialized = true;
      if (msg.type === "error" && cell) {
        cell.text += String(msg.message || "Python failed.") + "\n";
        cell.isError = true;
      }
      if (cell) {
        nbExecCount += 1;
        cell.exec = nbExecCount;
        updateNotebookCellOutput(cell);
      }
      const prevId = nbRunningCellId;
      nbRunningCellId = null;
      const cellEl = notebookCellsEl && notebookCellsEl.querySelector(`[data-cell-id="${prevId}"]`);
      if (cellEl) {
        cellEl.classList.remove("is-running");
      const execEl = cellEl.querySelector(".nb-exec");
      if (execEl && cell) execEl.textContent = `In [${cell.exec}]:`;
      updateNotebookCellOutput(cell);
      }
      if (msg.type === "error") {
        nbRunQueue = [];
        setPracticeState("Error", "error");
        setPracticeBusy(false);
      } else if (nbRunQueue.length) {
        const nextId = nbRunQueue.shift();
        runNotebookCell(nextId, false);
      } else {
        setPracticeState(msg.type === "exited" ? "Exited" : "Done", msg.type === "exited" ? undefined : "ok");
        setPracticeBusy(false);
      }
    }
    return;
  }

  if (msg.type === "status") {
    setPracticeState(msg.message, "busy");
  } else if (msg.type === "running") {
    setPracticeState("Running…", "busy");
  } else if (msg.type === "pkglog") {
    writePracticePkgLog(msg.text);
  } else if (msg.type === "stdout") {
    writePracticeOutput(msg.text, "out");
  } else if (msg.type === "stderr") {
    writePracticeOutput(msg.text, "error");
  } else if (msg.type === "image") {
    appendPlotImage(practicePlots, msg.dataUrl);
    const scrollWrap = practiceOutput.parentElement;
    if (scrollWrap) scrollWrap.scrollTop = scrollWrap.scrollHeight;
  } else if (msg.type === "prompt") {
    answerPracticePrompt(msg.text);
  } else if (msg.type === "done") {
    pythonRuntimeInitialized = true;
    const hasPkgLog = Boolean(practicePkgLog && practicePkgLog.textContent);
    if (!practiceOutput.textContent && !hasPkgLog && (!practicePlots || !practicePlots.children.length)) {
      writePracticeOutput("(no output)\n", "out");
    }
    setPracticeState("Done", "ok");
    setPracticeBusy(false);
    practiceCode.focus();
  } else if (msg.type === "exited") {
    pythonRuntimeInitialized = true;
    setPracticeState("Exited");
    setPracticeBusy(false);
    practiceCode.focus();
  } else if (msg.type === "error") {
    pythonRuntimeInitialized = true;
    writePracticeOutput(String(msg.message || "Python failed.") + "\n", "error");
    setPracticeState("Error", "error");
    setPracticeBusy(false);
    practiceCode.focus();
  }
}

function ensurePracticeWorker() {
  if (practiceWorker) return practiceWorker;

  const worker = new Worker("pyodide-worker.js", { type: "module" });
  worker.onmessage = (event) => handlePracticeMessage(event.data);
  worker.onerror = (event) => {
    event.preventDefault();
    worker.terminate();
    if (practiceWorker === worker) practiceWorker = null;
    writePracticeOutput("Could not start Python. Check your connection and try again.\n", "error");
    setPracticeState("Error", "error");
    setPracticeBusy(false);
  };
  practiceWorker = worker;
  return worker;
}

function practiceLangLabel(lang) {
  if (lang === "flutter") return "Flutter";
  if (lang === "dart") return "Dart";
  if (lang === "csharp") return "C#";
  return "Python";
}

function practiceUsesArgv(code) {
  return /\bargv\b/.test(code) && /\bsys\b/.test(code);
}

function parsePracticeArgs(raw) {
  const out = [];
  let current = "";
  let quote = null;
  let started = false;
  for (const ch of String(raw)) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) {
        out.push(current);
        current = "";
        started = false;
      }
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) out.push(current);
  return out;
}

function dartPackageDependencies(code) {
  const names = new Set();
  const source = String(code)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  const pattern = /\b(?:import|export)\s+['"]package:([A-Za-z0-9_]+)\//g;
  let match;
  while ((match = pattern.exec(source))) {
    if (!DART_SDK_PACKAGES.has(match[1])) names.add(match[1]);
  }
  return Array.from(names);
}

function practicePromptFor(lang) {
  if (lang === "flutter") return "Press Run to build and preview your Flutter app.\n";
  return "Press Run to execute your " + practiceLangLabel(lang) + " code.\n";
}

function showPracticeOutput(show) {
  if (practiceOutput) practiceOutput.classList.toggle("hidden", !show);
  if (practicePreview) practicePreview.classList.toggle("hidden", show);
}

function applyPythonModeChrome() {
  const isNb = practiceLang === "python" && pythonMode === "notebook";
  if (pythonModeSwitch) {
    pythonModeSwitch.classList.toggle("hidden", practiceLang !== "python");
  }
  pythonModeBtns.forEach((btn) => {
    const active = btn.dataset.pyMode === pythonMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  if (practiceBody) practiceBody.classList.toggle("hidden", isNb);
  if (practiceNotebook) practiceNotebook.classList.toggle("hidden", !isNb);
  if (practiceFoot) practiceFoot.classList.toggle("hidden", isNb);
  if (practiceRun) {
    practiceRun.innerHTML = "";
    const icon = document.createElement("span");
    icon.className = "run-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = "&#9654;";
    practiceRun.append(icon, document.createTextNode(" Run code"));
  }
  if (practiceNote) {
    practiceNote.textContent = PRACTICE_NOTES[practiceLang];
  }
  if (nbStopBtn) nbStopBtn.classList.toggle("hidden", !practiceBusy || !isNb);
  if (practiceStop) practiceStop.classList.toggle("hidden", !practiceBusy || isNb);
}

function setPythonMode(mode) {
  if (mode !== "editor" && mode !== "notebook") return;
  if (pythonMode === mode) return;
  hideSuggest();
  clearGhost();
  stopPractice(false);
  pythonMode = mode;
  try { localStorage.setItem(PYTHON_MODE_KEY, mode); } catch (_) {}
  applyPythonModeChrome();
  if (mode === "notebook") {
    renderNotebookCells();
  } else {
    practiceCode.focus();
  }
}

function applyPracticeLangChrome(lang) {
  if (practiceIntro) practiceIntro.textContent = PRACTICE_INTROS[lang];
  if (practiceNote) practiceNote.textContent = PRACTICE_NOTES[lang];
  if (practiceOutputLabel) {
    practiceOutputLabel.textContent = lang === "flutter" ? "Preview" : "Output";
  }
  practiceLangs.forEach((btn) => {
    const active = btn.dataset.lang === lang;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  applyPythonModeChrome();
}

function setPracticeLang(lang) {
  if (lang === practiceLang || !PRACTICE_STARTERS[lang]) return;
  practiceDrafts[practiceLang] = practiceCode.value;
  stopPractice(false);
  hideSuggest();
  clearGhost();
  practiceLang = lang;
  applyPracticeLangChrome(lang);
  practiceCode.value = practiceDrafts[lang] || PRACTICE_STARTERS[lang];

  showPracticeOutput(lang !== "flutter");
  clearPracticeOutput(practicePromptFor(lang));
  setPracticeState("Ready");
  setPracticeBusy(false);
  practiceCode.focus();
}

function loadDartWasm() {
  if (window.DartWasm) return Promise.resolve(window.DartWasm);
  if (!dartWasmPromise) {
    dartWasmPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = DART_WASM_SCRIPT;
      script.onload = () => {
        if (window.DartWasm) resolve(window.DartWasm);
        else reject(new Error("The Dart runtime did not initialize."));
      };
      script.onerror = () =>
        reject(new Error("Could not load the Dart runtime. Check your connection."));
      document.head.appendChild(script);
    }).catch((err) => {
      dartWasmPromise = null;
      throw err;
    });
  }
  return dartWasmPromise;
}

async function ensureDartPad(engine) {
  if (dartPads[engine]) return dartPads[engine];
  const DartWasm = await loadDartWasm();
  const container = engine === "flutter" ? practicePreview : practiceSandbox;
  const pad = await DartWasm.createDartpad({
    engine,
    baseUrl: DART_WASM_BASE,
    container,
    onConsole: ({ message }) => {
      if (practiceLang === engine) writePracticeOutput(String(message) + "\n", "out");
    },
    onError: ({ message }) => {
      if (practiceLang === engine) writePracticeOutput(String(message) + "\n", "error");
    },
  });
  dartPads[engine] = pad;
  return pad;
}

function disposeDartPad(engine) {
  const pad = dartPads[engine];
  dartPads[engine] = null;
  if (!pad) return;
  try {
    pad.dispose();
  } catch (_) {}
}

async function runDartPractice(engine) {
  const code = practiceCode.value;
  if (!code.trim()) {
    showPracticeOutput(true);
    clearPracticeOutput("(nothing to run)\n");
    setPracticeState("Empty", "error");
    return;
  }

  practiceRunId += 1;
  const id = practiceRunId;
  const dependencies = dartPackageDependencies(code);
  practiceDrafts[engine] = code;
  showPracticeOutput(engine === "dart");
  clearPracticeOutput("");
  setPracticeState(
    dependencies.length
      ? "Resolving packages…"
      : engine === "flutter"
        ? "Building Flutter…"
        : "Compiling Dart…",
    "busy"
  );
  setPracticeBusy(true);

  try {
    const pad = await ensureDartPad(engine);
    if (id !== practiceRunId) return;
    setPracticeState(
      dependencies.length ? "Installing packages…" : "Running…",
      "busy"
    );
    const result = dependencies.length
      ? await pad.run(code, { dependencies })
      : await pad.run(code);
    if (id !== practiceRunId) return;
    const log = result && result.log ? String(result.log).trim() : "";
    if (log) {
      showPracticeOutput(true);
      writePracticeOutput(log + "\n", "error");
      setPracticeState("Error", "error");
    } else {
      if (engine === "dart" && !practiceOutput.textContent) {
        writePracticeOutput("(no output)\n", "out");
      }
      setPracticeState("Done", "ok");
    }
  } catch (err) {
    if (id !== practiceRunId) return;
    showPracticeOutput(true);
    writePracticeOutput(String(err && err.message ? err.message : err) + "\n", "error");
    setPracticeState("Error", "error");
  } finally {
    if (id === practiceRunId) {
      setPracticeBusy(false);
      practiceCode.focus();
    }
  }
}



async function runCsharpPractice() {
  const code = practiceCode.value;
  if (!code.trim()) {
    showPracticeOutput(true);
    clearPracticeOutput("(nothing to run)\n");
    setPracticeState("Empty", "error");
    return;
  }

  let stdin = "";
  if (csharpUsesStdin(code)) {
    const readLineCount = (code.match(/\bConsole\s*\.\s*ReadLine\s*\(/g) || []).length;
    const readKeyCount = (code.match(/\bConsole\s*\.\s*ReadKey\s*\(/g) || []).length;
    const max = Math.min(20, Math.max(1, readLineCount + readKeyCount));
    const lines = [];
    for (let i = 0; i < max; i++) {
      const label = readKeyCount && !readLineCount ? "Console.ReadKey (Cancel to stop)" : (i === 0 ? "Console input (Cancel to stop)" : "Console input line " + (i + 1) + " (Cancel to stop)");
      const value = window.prompt(label);
      if (value === null) break;
      lines.push(String(value));
      writePracticeOutput(String(value) + "\n", "out");
      if (readKeyCount && !readLineCount) break;
      if (readLineCount && lines.length >= readLineCount) break;
    }
    stdin = lines.join("\n") + (lines.length ? "\n" : "");
  }

  practiceRunId += 1;
  const id = practiceRunId;
  practiceDrafts.csharp = code;
  showPracticeOutput(true);
  if (!stdin) clearPracticeOutput("");
  setPracticeState("Running C#...", "busy");
  setPracticeBusy(true);

  const runWandbox = async () => {
    const controller = new AbortController();
    csharpAbort = controller;
    setPracticeState("Running C#...", "busy");
    const wbRes = await fetch("https://wandbox.org/api/compile.json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ compiler: "mono-6.12.0.199", code: code, stdin: stdin }),
    });
    if (id !== practiceRunId) return null;
    const w = await wbRes.json().catch(() => ({}));
    if (!wbRes.ok) throw new Error((w && (w.message || w.error)) || "Backup C# runner failed (HTTP " + wbRes.status + ").");
    return w;
  };

  const showWandbox = (w) => {
    const out = [w.compiler_error, w.compiler_output, w.program_output, w.program_error].filter(Boolean).join("");
    if (out) writePracticeOutput(out.endsWith("\n") ? out : out + "\n", (w.program_error || w.compiler_error) ? "error" : "out");
    else writePracticeOutput("(no output)\n", "out");
    const failed = (w.status && w.status !== "0") || Boolean(w.compiler_error) || Boolean(w.program_error);
    setPracticeState(failed ? "Error" : "Done", failed ? "error" : "ok");
  };

  try {
    let usedFallback = false;
    if (PISTON_URL.includes("emkc.org")) {
      try {
        const controller = new AbortController();
        csharpAbort = controller;
        const timeout = setTimeout(() => controller.abort(), 12000);
        const res = await fetch(PISTON_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            language: "csharp",
            version: "*",
            files: [{ name: "Main.cs", content: code }],
            stdin,
          }),
        }).finally(() => clearTimeout(timeout));
        if (id !== practiceRunId) return;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((data && (data.message || data.error)) || "piston-http-" + res.status);
        const run = data.run || {};
        const compile = data.compile;
        let text = "";
        if (compile) text += (compile.stdout || "") + (compile.stderr || "");
        if (run.stdout) text += run.stdout;
        const errText = run.stderr || "";
        if (text) writePracticeOutput(text.endsWith("\n") ? text : text + "\n", "out");
        if (errText) writePracticeOutput(errText.endsWith("\n") ? errText : errText + "\n", "error");
        if (!text && !errText) writePracticeOutput("(no output)\n", "out");
        const failed = Boolean(run.code);
        setPracticeState(failed ? "Error" : "Done", failed ? "error" : "ok");
        return;
      } catch (e) {
        if (id !== practiceRunId) return;
        if (e && e.name === "AbortError" && csharpAbort === null) return;
        usedFallback = true;
      }
    }

    if (usedFallback || !PISTON_URL.includes("emkc.org")) {
      const controller = new AbortController();
      csharpAbort = controller;
      // if custom URL, try it directly; if emkc failed, try wandbox
      if (!PISTON_URL.includes("emkc.org")) {
        const res = await fetch(PISTON_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ language: "csharp", version: "*", files: [{ name: "Main.cs", content: code }], stdin }),
        });
        if (id !== practiceRunId) return;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((data && (data.message || data.error)) || "The C# runner failed (HTTP " + res.status + ").");
        const run = data.run || {};
        const compile = data.compile;
        let text = "";
        if (compile) text += (compile.stdout || "") + (compile.stderr || "");
        if (run.stdout) text += run.stdout;
        const errText = run.stderr || "";
        if (text) writePracticeOutput(text.endsWith("\n") ? text : text + "\n", "out");
        if (errText) writePracticeOutput(errText.endsWith("\n") ? errText : errText + "\n", "error");
        if (!text && !errText) writePracticeOutput("(no output)\n", "out");
        const failed = Boolean(run.code);
        setPracticeState(failed ? "Error" : "Done", failed ? "error" : "ok");
        return;
      }
      const w = await runWandbox();
      if (w === null || id !== practiceRunId) return;
      showWandbox(w);
      return;
    }
  } catch (err) {
    if (id !== practiceRunId) return;
    showPracticeOutput(true);
    writePracticeOutput(String(err && err.message ? err.message : err) + "\n", "error");
    setPracticeState("Error", "error");
  } finally {
    if (id === practiceRunId) {
      setPracticeBusy(false);
      csharpAbort = null;
      practiceCode.focus();
    }
  }
}

function stopPractice(showMessage) {
  const wasBusy = practiceBusy;
  const wasNbCell = nbRunningCellId;
  nbRunningCellId = null;
  nbRunQueue = [];
  practiceRunId += 1;
  if (practiceLang === "python") {
    if (practiceWorker) {
      practiceWorker.terminate();
      practiceWorker = null;
    }
  } else if (practiceLang === "csharp") {
    if (csharpAbort) {
      const controller = csharpAbort;
      csharpAbort = null;
      try {
        controller.abort();
      } catch (_) {}
    }
  } else if (wasBusy) {
    disposeDartPad(practiceLang);
  }
  if (wasNbCell && notebookCellsEl) {
    const cellEl = notebookCellsEl.querySelector(`[data-cell-id="${wasNbCell}"]`);
    if (cellEl) cellEl.classList.remove("is-running");
  }
  setPracticeBusy(false);
  if (showMessage && wasBusy) {
    if (wasNbCell) {
      const cell = nbCells.find((c) => c.id === wasNbCell);
      if (cell) {
        cell.text += "[stopped]\n";
        cell.isError = true;
        updateNotebookCellOutput(cell);
      }
    } else {
      showPracticeOutput(true);
      writePracticeOutput("[stopped]\n", "error");
    }
    setPracticeState("Stopped", "error");
  }
}

function ghHeaders() {
  return { Authorization: "Bearer " + ghSession, "Content-Type": "application/json" };
}

function ghClearSession() {
  ghSession = null;
  ghLogin = "";
  try {
    sessionStorage.removeItem(GH_SESSION_KEY);
  } catch (_) {}
  updateGhUi();
}

function updateGhUi() {
  if (practiceGitHub) practiceGitHub.textContent = ghLogin || "Connect GitHub";
  if (practicePush) practicePush.classList.toggle("hidden", !ghSession);
}

async function refreshGhUser() {
  if (!ghSession) {
    updateGhUi();
    return;
  }
  try {
    const res = await fetch(BACKEND_URL + "/auth/github/me", { headers: ghHeaders() });
    if (!res.ok) throw new Error("not connected");
    const data = await res.json();
    ghLogin = String(data.login || "");
  } catch (_) {
    ghClearSession();
    return;
  }
  updateGhUi();
}

function setNotebookNotice(message, tone, linkUrl = "") {
  if (!notebookNotice) return;
  if (!message && !linkUrl) {
    notebookNotice.textContent = "";
    notebookNotice.classList.add("hidden");
    notebookNotice.classList.remove("is-error");
    return;
  }
  notebookNotice.textContent = "";
  notebookNotice.classList.remove("hidden");
  notebookNotice.classList.toggle("is-error", tone === "error");
  if (message) notebookNotice.append(document.createTextNode(message));
  if (linkUrl) {
    const a = document.createElement("a");
    a.href = linkUrl;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = linkUrl;
    notebookNotice.append(a);
  }
}

function isNotebookActive() {
  return practiceLang === "python" && pythonMode === "notebook";
}

function splitIpynbLines(str) {
  const s = String(str ?? "").replace(/\r\n/g, "\n");
  if (!s) return [];
  const parts = s.split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? line + "\n" : line));
}

function buildNotebookIpynb(cells) {
  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: "Python 3",
        language: "python",
        name: "python3",
      },
      language_info: {
        name: "python",
        version: "3.14",
      },
    },
    cells: cells.map((cell) => {
      const outputs = [];
      if (cell.text) {
        outputs.push({
          output_type: "stream",
          name: cell.isError ? "stderr" : "stdout",
          text: splitIpynbLines(cell.text),
        });
      }
      (cell.images || []).forEach((dataUrl) => {
        const b64 = String(dataUrl).replace(/^data:image\/png;base64,/, "");
        if (b64) {
          outputs.push({
            output_type: "display_data",
            data: { "image/png": b64 },
            metadata: {},
          });
        }
      });
      return {
        cell_type: "code",
        execution_count: typeof cell.exec === "number" ? cell.exec : null,
        metadata: {},
        outputs,
        source: splitIpynbLines(cell.code),
      };
    }),
  };
  return JSON.stringify(nb, null, 2);
}

function currentPracticeCode(fileName = "") {
  if (isNotebookActive()) {
    if (!nbCells.some((c) => c.code.trim())) return "";
    if (fileName && fileName.toLowerCase().endsWith(".py")) {
      return nbCells.map((c) => "# %%\n" + c.code).join("\n\n");
    }
    return buildNotebookIpynb(nbCells);
  }
  return practiceCode.value;
}

function ghSavePendingPractice() {
  const payload = {
    lang: practiceLang,
    mode: pythonMode,
    code: practiceCode.value,
    cells: nbCells.map((c) => ({
      id: c.id,
      code: c.code,
      exec: c.exec,
      text: c.text,
      isError: c.isError,
      images: c.images || [],
    })),
  };
  try {
    localStorage.setItem(GH_PENDING_KEY, JSON.stringify(payload));
  } catch (_) {
    try {
      payload.cells = payload.cells.map((c) => ({ ...c, images: [] }));
      localStorage.setItem(GH_PENDING_KEY, JSON.stringify(payload));
    } catch (_) {}
  }
  saveNbDraft();
}

function ghRestorePendingPractice() {
  let pending = null;
  try {
    pending = JSON.parse(localStorage.getItem(GH_PENDING_KEY) || "null");
  } catch (_) {}
  try {
    localStorage.removeItem(GH_PENDING_KEY);
  } catch (_) {}
  if (!pending || !PRACTICE_STARTERS[pending.lang]) return false;
  practiceLang = pending.lang;
  if (pending.mode === "notebook" || pending.mode === "editor") {
    pythonMode = pending.mode;
    try { localStorage.setItem(PYTHON_MODE_KEY, pythonMode); } catch (_) {}
  }
  if (Array.isArray(pending.cells) && pending.cells.length) {
    nbCells = pending.cells.map((c, idx) => ({
      id: String(c.id || "nb-restored-" + idx),
      code: String(c.code || ""),
      exec: typeof c.exec === "number" ? c.exec : null,
      text: String(c.text || ""),
      isError: Boolean(c.isError),
      images: Array.isArray(c.images) ? c.images : [],
    }));
    saveNbDraft();
  }
  practiceDrafts[pending.lang] = pending.code || PRACTICE_STARTERS[pending.lang];
  applyPracticeLangChrome(practiceLang);
  practiceCode.value = practiceDrafts[pending.lang];

  if (isNotebookActive()) {
    renderNotebookCells();
  } else {
    showPracticeOutput(practiceLang !== "flutter");
    clearPracticeOutput(practicePromptFor(practiceLang));
  }
  setPracticeState("Ready");
  setPracticeBusy(false);
  return true;
}

function connectGh() {
  if (ghSession) {
    refreshGhUser();
    return;
  }
  ghSavePendingPractice();
  window.location.href = BACKEND_URL + "/auth/github/login";
}

function practiceGhPath(lang, fileName) {
  const folder = lang === "flutter" ? "practice/lib" : "practice";
  const fallback = isNotebookActive() ? "notebook.ipynb" : (lang === "python" ? "main.py" : "main.dart");
  return folder + "/" + (fileName || fallback);
}

function ghFileStorageKey(lang) {
  return GH_FILE_KEY + (lang === "python" && isNotebookActive() ? "python_nb" : lang);
}

function ghDefaultFileName(lang) {
  let last = "";
  try {
    last = localStorage.getItem(ghFileStorageKey(lang)) || "";
  } catch (_) {}
  if (last) return last;
  if (lang === "python") return isNotebookActive() ? "notebook.ipynb" : "main.py";
  return "main.dart";
}

function ghCleanFileName(raw, lang) {
  const isNb = lang === "python" && isNotebookActive();
  const ext = isNb ? ".ipynb" : (lang === "python" ? ".py" : ".dart");
  let name = String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^A-Za-z0-9._/-]/g, "-");
  if (!name) return ghDefaultFileName(lang);
  const low = name.toLowerCase();
  if (isNb) {
    if (!low.endsWith(".ipynb") && !low.endsWith(".py")) name += ".ipynb";
  } else if (!low.endsWith(ext)) {
    name += ext;
  }
  return name;
}

function showPracticeNotice(message, tone, linkUrl = "") {
  if (isNotebookActive()) {
    setNotebookNotice(message, tone, linkUrl);
    return;
  }
  showPracticeOutput(true);
  writePracticeOutput(message + (linkUrl || "") + "\n", tone === "error" ? "error" : "out");
}

async function pushGh() {
  if (!ghSession) {
    connectGh();
    return;
  }
  if (practiceBusy) return;
  if (!currentPracticeCode().trim()) {
    setPracticeState("Empty", "error");
    return;
  }

  let repo = "";
  try {
    repo = localStorage.getItem(GH_REPO_KEY) || "";
  } catch (_) {}
  repo = window.prompt("New GitHub repository name:", repo || "codementor-practice");
  if (repo === null) return;
  repo = repo.trim() || "codementor-practice";
  try {
    localStorage.setItem(GH_REPO_KEY, repo);
  } catch (_) {}

  const lang = practiceLang;
  const rawName = window.prompt("File name in the repo:", ghDefaultFileName(lang));
  if (rawName === null) return;
  const fileName = ghCleanFileName(rawName, lang);
  try {
    localStorage.setItem(ghFileStorageKey(lang), fileName);
  } catch (_) {}
  const content = currentPracticeCode(fileName);

  let isPrivate = true;
  let repoExists = false;
  try {
    const checkRes = await fetch(BACKEND_URL + "/github/repo?name=" + encodeURIComponent(repo), {
      headers: { Authorization: "Bearer " + ghSession },
    });
    const checkData = await checkRes.json().catch(() => ({}));
    if (checkRes.status === 401) {
      ghClearSession();
      showPracticeNotice("GitHub session expired. Connect again.", "error");
      setPracticeState("Error", "error");
      return;
    }
    if (checkRes.ok && checkData.exists) {
      repoExists = true;
      isPrivate = !!checkData.private;
    } else if (checkRes.ok) {
      isPrivate = window.confirm(
        'Create "' + repo + '" as a private repository? (Cancel = public)'
      );
    } else {
      isPrivate = window.confirm(
        'Create "' + repo + '" as a private repository? (Cancel = public)'
      );
    }
  } catch (_) {
    isPrivate = window.confirm(
      'Create "' + repo + '" as a private repository? (Cancel = public)'
    );
  }

  const message =
    "Practice " + practiceLangLabel(lang) + (isNotebookActive() ? " Notebook" : "") + " - " + fileName + " - " + new Date().toISOString().slice(0, 10);
  setPracticeState("Pushing...", "busy");

  try {
    const res = await fetch(BACKEND_URL + "/github/push", {
      method: "POST",
      headers: ghHeaders(),
      body: JSON.stringify({
        repo,
        private: isPrivate,
        path: practiceGhPath(lang, fileName),
        content,
        message,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      ghClearSession();
      showPracticeNotice("GitHub session expired. Connect again.", "error");
      setPracticeState("Error", "error");
      return;
    }
    if (!res.ok) throw new Error(data.detail || "Push failed.");
    showPracticeNotice("Pushed to ", "ok", data.html_url || "");
    setPracticeState("Pushed", "ok");
  } catch (err) {
    showPracticeNotice(String(err && err.message ? err.message : err), "error");
    setPracticeState("Error", "error");
  }
}

function handleGhReturn() {
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  if (!hash) return false;
  const params = new URLSearchParams(hash);
  const sid = params.get("gh");
  const error = params.get("gh_error");
  if (!sid && !error) return false;
  window.history.replaceState(null, "", location.pathname + location.search);

  if (sid) {
    ghSession = sid;
    try {
      sessionStorage.setItem(GH_SESSION_KEY, sid);
    } catch (_) {}
  }
  updateGhUi();
  ghRestorePendingPractice();

  if (!practiceDialog.open) practiceDialog.showModal();
  if (error) {
    if (isNotebookActive()) {
      setNotebookNotice(error, "error");
    } else {
      showPracticeOutput(true);
      clearPracticeOutput("");
      writePracticeOutput(error + "\n", "error");
    }
    setPracticeState("GitHub error", "error");
  } else {
    if (isNotebookActive()) {
      setNotebookNotice("Connected to GitHub. Click Push to GitHub to save this notebook (.ipynb) to a repository.", "ok");
    } else {
      clearPracticeOutput("Connected to GitHub. Use Push to save this file to a new repository.\n");
    }
    setPracticeState("Connected");
  }
  refreshGhUser();
  return true;
}

function showLoginError(message) {
  if (!loginError) return;
  if (message) {
    if (loginWait) loginWait.classList.add("hidden");
    loginError.textContent = message;
    loginError.classList.remove("hidden");
  } else {
    loginError.textContent = "";
    loginError.classList.add("hidden");
  }
}

function updateSignInUi() {
  if (userEmail) userEmail.classList.toggle("hidden", !appSession);
  if (signOutBtn) signOutBtn.classList.toggle("hidden", !appSession);
}

function renderGoogleButton() {
  if (!window.google || !window.google.accounts || !window.google.accounts.id) {
    showLoginError("Could not load Google sign-in.");
    return;
  }
  window.google.accounts.id.initialize({
    client_id: authConfig.google_client_id,
    callback: onGoogleCredential,
    ux_mode: "redirect",
    login_uri: BACKEND_URL + "/api/auth/google/callback",
  });
  window.google.accounts.id.renderButton(document.getElementById("googleBtn"), {
    theme: "filled_black",
    size: "large",
    text: "signin_with",
    width: 260,
  });
  if (loginWait) loginWait.classList.add("hidden");
}

function loadGoogleScript() {
  if (window.google && window.google.accounts) {
    renderGoogleButton();
    return;
  }
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.onload = renderGoogleButton;
  script.onerror = () => showLoginError("Could not load Google sign-in.");
  document.head.appendChild(script);
}

function showLoginGate() {
  if (loginGate) loginGate.classList.remove("hidden");
  const hasError = loginError && !loginError.classList.contains("hidden");
  if (loginWait && !hasError) loginWait.classList.remove("hidden");
  if (!authConfig.google_client_id) {
    showLoginError("Google sign-in is not configured on the server.");
    return;
  }
  loadGoogleScript();
}

async function onGoogleCredential(response) {
  showLoginError("");
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Sign-in failed.");
    appSession = data.session;
    try {
      localStorage.setItem(APP_SESSION_KEY, appSession);
    } catch (_) {}
    if (userEmail) userEmail.textContent = data.email || "";
    if (loginGate) loginGate.classList.add("hidden");
    updateSignInUi();
  } catch (err) {
    showLoginError(String(err && err.message ? err.message : err));
  }
}

function handleAuthReturn() {
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  if (!hash) return false;
  const params = new URLSearchParams(hash);
  const sid = params.get("auth");
  const error = params.get("auth_error");
  if (!sid && !error) return false;
  window.history.replaceState(null, "", location.pathname + location.search);

  if (sid) {
    appSession = sid;
    try {
      localStorage.setItem(APP_SESSION_KEY, sid);
      localStorage.setItem("codementor_signed_before", "1");
    } catch (_) {}
  }
  updateSignInUi();
  if (error) showLoginError(error);
  if (sid) initAuth();
  return true;
}

function signOutNow() {
  const session = appSession;
  appSession = null;
  try {
    localStorage.removeItem(APP_SESSION_KEY);
  } catch (_) {}
  if (session) {
    fetch(BACKEND_URL + "/api/auth/logout", {
      method: "POST",
      headers: { Authorization: "Bearer " + session },
    }).catch(() => {});
  }
  if (userEmail) userEmail.textContent = "";
  updateSignInUi();
  showLoginGate();
}

async function initAuth() {
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/config");
    if (res.ok) authConfig = await res.json();
  } catch (_) {}

  if (!authConfig.require_auth) {
    if (loginGate) loginGate.classList.add("hidden");
    if (loginWait) loginWait.classList.add("hidden");
    updateSignInUi();
    return;
  }

  if (appSession) {
    try {
      const res = await fetch(BACKEND_URL + "/api/auth/me", {
        headers: { Authorization: "Bearer " + appSession },
      });
      if (res.ok) {
        const me = await res.json();
        if (userEmail) userEmail.textContent = me.email || "";
        try { localStorage.setItem("codementor_signed_before", "1"); } catch (_) {}
        if (loginGate) loginGate.classList.add("hidden");
        if (loginWait) loginWait.classList.add("hidden");
        updateSignInUi();
        return;
      }
    } catch (_) {}
    appSession = null;
    try {
      localStorage.removeItem(APP_SESSION_KEY);
    } catch (_) {}
  }
  updateSignInUi();
  showLoginGate();
}

function openPractice() {
  applyPracticeLangChrome(practiceLang);
  updateGhUi();
  if (ghSession) refreshGhUser();
  if (!practiceCode.value.trim()) {
    practiceCode.value = practiceDrafts[practiceLang] || PRACTICE_STARTERS[practiceLang];
  }

  if (!practiceOutput.textContent) {
    clearPracticeOutput(practicePromptFor(practiceLang));
  }
  if (!practiceDialog.open) practiceDialog.showModal();
  if (practiceLang === "python" && pythonMode === "notebook") {
    renderNotebookCells();
  } else {
    showPracticeOutput(practiceLang !== "flutter");
    practiceCode.focus();
  }
}

function resetPractice() {
  stopPractice(false);
  if (practiceLang === "python" && pythonMode === "notebook") {
    restartNotebookKernel(true);
    return;
  }
  practiceDrafts[practiceLang] = PRACTICE_STARTERS[practiceLang];
  practiceCode.value = PRACTICE_STARTERS[practiceLang];

  showPracticeOutput(practiceLang !== "flutter");
  clearPracticeOutput(practicePromptFor(practiceLang));
  setPracticeState("Ready");
  setPracticeBusy(false);
  practiceCode.focus();
}

function runPythonWorker(code, keepState, echoExpr) {
  let args = [];
  if (practiceUsesArgv(code)) {
    const raw = window.prompt(
      "Command-line arguments (space-separated)",
      practiceArgs
    );
    if (raw !== null) practiceArgs = raw;
    args = raw === null ? [] : parsePracticeArgs(raw);
  }

  let stdinText = "";
  if (!practiceStdinSAB && codeUsesStdin("python", code)) {
    stdinText = collectPromptStdin(code);
  }

  practiceRunId += 1;
  const id = practiceRunId;
  setPracticeState("Starting Python…", "busy");
  setPracticeBusy(true);

  try {
    const payload = {
      id,
      code,
      input: stdinText,
      args,
      keepState: Boolean(keepState),
      echoExpr: Boolean(echoExpr),
    };
    if (practiceStdinSAB) payload.stdinSAB = practiceStdinSAB;
    ensurePracticeWorker().postMessage(payload);
  } catch (err) {
    const msg = "Could not start Python: " + (err.message || err) + "\n";
    if (nbRunningCellId) {
      const cell = nbCells.find((c) => c.id === nbRunningCellId);
      if (cell) {
        cell.text += msg;
        cell.isError = true;
        updateNotebookCellOutput(cell);
      }
      nbRunningCellId = null;
      nbRunQueue = [];
    } else {
      writePracticeOutput(msg, "error");
    }
    setPracticeState("Error", "error");
    setPracticeBusy(false);
  }
}

function runPractice() {
  if (practiceBusy) return;
  if (practiceLang === "csharp") {
    runCsharpPractice();
    return;
  }
  if (practiceLang !== "python") {
    runDartPractice(practiceLang);
    return;
  }
  if (pythonMode === "notebook") {
    runAllNotebookCells();
    return;
  }

  const code = practiceCode.value;
  if (!code.trim()) {
    clearPracticeOutput("(nothing to run)\n");
    setPracticeState("Empty", "error");
    return;
  }
  clearPracticeOutput("");
  runPythonWorker(code, false, false);
}

// ── Python Notebook Mode ──────────────────────────────────────────────────
function autoResizeCell(el, minHeightPx = 0) {
  if (!el) return;
  const min = window.matchMedia && window.matchMedia("(max-width: 560px)").matches ? 48 : 56;
  el.style.height = "auto";
  const baseH = Math.max(min, el.scrollHeight, minHeightPx);
  el.style.height = baseH + "px";
  const hScroll = el.offsetHeight - el.clientHeight;
  if (hScroll > 0) {
    el.style.height = (baseH + hScroll) + "px";
  }
}

function updateNotebookCellOutput(cell) {
  if (!notebookCellsEl || !cell) return;
  const cellEl = notebookCellsEl.querySelector(`[data-cell-id="${cell.id}"]`);
  if (!cellEl) return;
  const outWrap = cellEl.querySelector(".nb-cell-out");
  const pkgEl = cellEl.querySelector(".nb-cell-pkglog");
  const textEl = cellEl.querySelector(".nb-cell-text");
  const plotsEl = cellEl.querySelector(".nb-cell-plots");
  const outPrompt = cellEl.querySelector(".nb-prompt-out");
  if (!outWrap || !textEl || !plotsEl) return;

  const hasPkg = Boolean(cell.pkgLog);
  const hasText = Boolean(cell.text);
  const hasPlots = Boolean(cell.images && cell.images.length);
  const hasOut = hasPkg || hasText || hasPlots;
  if (pkgEl) {
    pkgEl.textContent = cell.pkgLog || "";
    pkgEl.classList.toggle("hidden", !hasPkg);
  }
  textEl.textContent = cell.text || "";
  textEl.classList.toggle("has-error", Boolean(cell.isError));
  textEl.classList.toggle("hidden", !hasText);
  plotsEl.innerHTML = "";
  (cell.images || []).forEach((src) => appendPlotImage(plotsEl, src));
  plotsEl.classList.toggle("hidden", !hasPlots);
  outWrap.classList.toggle("hidden", !hasOut);
  if (outPrompt) outPrompt.textContent = hasOut && cell.exec ? `Out [${cell.exec}]:` : "";
}

function addNotebookCell(afterId = null, initialCode = "", focusNew = true) {
  nbCellSeq += 1;
  const cell = {
    id: "nb-" + Date.now() + "-" + nbCellSeq,
    code: initialCode,
    exec: null,
    text: "",
    isError: false,
    images: [],
  };
  const idx = afterId ? nbCells.findIndex((c) => c.id === afterId) : -1;
  if (idx >= 0) nbCells.splice(idx + 1, 0, cell);
  else nbCells.push(cell);
  saveNbDraft();
  renderNotebookCells(focusNew ? cell.id : null);
  return cell;
}

function moveNotebookCell(cellId, delta) {
  const idx = nbCells.findIndex((c) => c.id === cellId);
  const next = idx + delta;
  if (idx < 0 || next < 0 || next >= nbCells.length) return;
  const [item] = nbCells.splice(idx, 1);
  nbCells.splice(next, 0, item);
  saveNbDraft();
  renderNotebookCells(cellId);
}

function deleteNotebookCell(cellId) {
  if (nbCells.length <= 1 || nbRunningCellId === cellId) return;
  nbCells = nbCells.filter((c) => c.id !== cellId);
  saveNbDraft();
  renderNotebookCells();
}

function clearNotebookOutputs() {
  nbCells.forEach((c) => {
    c.exec = null;
    c.pkgLog = "";
    c.text = "";
    c.isError = false;
    c.images = [];
  });
  nbExecCount = 0;
  saveNbDraft();
  renderNotebookCells();
  setNotebookNotice("");
  setPracticeState("Ready");
}

function restartNotebookKernel(resetCells = false) {
  stopPractice(false);
  if (resetCells) {
    nbCells = [
      {
        id: "nb-" + Date.now(),
        code: "# Write Python code in this cell and press Shift+Enter or Run\n",
        exec: null,
        text: "",
        isError: false,
        images: [],
      },
    ];
  } else {
    nbCells.forEach((c) => {
      c.exec = null;
    });
  }
  nbExecCount = 0;
  // stopPractice() already terminated the Python worker, so the next cell run
  // boots a fresh runtime — there is no live kernel left to reset here.
  saveNbDraft();
  renderNotebookCells();
  setNotebookNotice("");
  setPracticeState(resetCells ? "Ready" : "Kernel restarted", resetCells ? undefined : "ok");
}

function runNotebookCell(cellId, clearQueue = true) {
  if (practiceBusy && clearQueue) return;
  const cell = nbCells.find((c) => c.id === cellId);
  if (!cell) return;
  if (clearQueue) nbRunQueue = [];

  if (!cell.code.trim()) {
    if (nbRunQueue.length) {
      runNotebookCell(nbRunQueue.shift(), false);
    } else {
      setPracticeBusy(false);
      setPracticeState("Ready");
    }
    return;
  }

  cell.pkgLog = "";
  cell.text = "";
  cell.isError = false;
  cell.images = [];
  nbRunningCellId = cell.id;
  updateNotebookCellOutput(cell);
  const cellEl = notebookCellsEl && notebookCellsEl.querySelector(`[data-cell-id="${cell.id}"]`);
  if (cellEl) {
    cellEl.classList.add("is-running");
    const execEl = cellEl.querySelector(".nb-exec");
    if (execEl) execEl.textContent = "In [*]:";
  }
  runPythonWorker(cell.code, true, true);
}

function runAllNotebookCells() {
  if (practiceBusy || !nbCells.length) return;
  nbRunQueue = nbCells.slice(1).map((c) => c.id);
  runNotebookCell(nbCells[0].id, false);
}

function renderNotebookCells(focusCellId = null) {
  if (!notebookCellsEl) return;
  hideSuggest();
  notebookCellsEl.innerHTML = "";

  nbCells.forEach((cell, idx) => {
    const card = document.createElement("div");
    card.className = "nb-cell" + (nbRunningCellId === cell.id ? " is-running" : "");
    card.dataset.cellId = cell.id;

    const head = document.createElement("div");
    head.className = "nb-cell-head";

    const runBtn = document.createElement("button");
    runBtn.type = "button";
    runBtn.className = "nb-run-btn";
    runBtn.textContent = "▶ Run";
    runBtn.disabled = practiceBusy;
    runBtn.onclick = () => runNotebookCell(cell.id, true);

    const tools = document.createElement("div");
    tools.className = "nb-cell-tools";

    const mkBtn = (label, title, onClick, disabled = false) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "nb-icon-btn";
      b.textContent = label;
      b.title = title;
      b.disabled = disabled;
      b.onclick = onClick;
      return b;
    };

    tools.append(
      mkBtn("↑", "Move cell up", () => moveNotebookCell(cell.id, -1), idx === 0),
      mkBtn("↓", "Move cell down", () => moveNotebookCell(cell.id, 1), idx === nbCells.length - 1),
      mkBtn("+ Below", "Add cell below", () => addNotebookCell(cell.id, "", true)),
      mkBtn("Delete", "Delete cell", () => deleteNotebookCell(cell.id), nbCells.length <= 1)
    );

    head.append(runBtn, tools);

    const inRow = document.createElement("div");
    inRow.className = "nb-row nb-row-in";

    const exec = document.createElement("div");
    exec.className = "nb-prompt nb-exec";
    exec.textContent = nbRunningCellId === cell.id ? "In [*]:" : (cell.exec ? `In [${cell.exec}]:` : "In [ ]:");

    const wrap = document.createElement("div");
    wrap.className = "nb-editor-wrap";

    const ta = document.createElement("textarea");
    ta.className = "nb-cell-code";
    ta.spellcheck = false;
    ta.autocapitalize = "off";
    ta.autocomplete = "off";
    ta.wrap = "off";
    ta.setAttribute("aria-label", `Notebook cell ${idx + 1}`);
    ta.value = cell.code;

    ta.addEventListener("input", () => {
      cell.code = ta.value;
      saveNbDraft();
      autoResizeCell(ta);
      updateSuggest(false, ta);
      scheduleGhost(ta);
    });
    ta.addEventListener("focus", () => {
      activeSuggestInput = ta;
    });
    ta.addEventListener("scroll", () => {
      if (suggestItems.length && activeSuggestInput === ta) positionSuggest(ta.selectionStart, ta);
      if (ghostInput === ta && ghostText) syncGhostScroll(ta);
    });
    ta.addEventListener("mouseup", () => checkGhostCaret(ta));
    ta.addEventListener("blur", () => {
      setTimeout(() => {
        if (activeSuggestInput === ta) hideSuggest();
        if (ghostInput === ta) clearGhost();
      }, 120);
    });
    ta.addEventListener("paste", (e) => {
      e.preventDefault();
      setPracticeState("Paste is off — type your code");
    });
    ta.addEventListener("drop", (e) => {
      e.preventDefault();
      setPracticeState("Paste is off — type your code");
    });
    ta.addEventListener("dragover", (e) => e.preventDefault());
    ta.addEventListener("keydown", (e) => {
      if (handleSuggestKeydown(e, ta)) return;
      if (handleGhostKeydown(e, ta)) return;
      if (e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        hideSuggest();
        clearGhost();
        const nextCell = nbCells[idx + 1] || addNotebookCell(cell.id, "", false);
        runNotebookCell(cell.id, true);
        const nextTa = notebookCellsEl.querySelector(`[data-cell-id="${nextCell.id}"] .nb-cell-code`);
        if (nextTa) nextTa.focus();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        hideSuggest();
        clearGhost();
        runNotebookCell(cell.id, true);
      }
    });
    ta.addEventListener("keyup", (e) => {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
        checkGhostCaret(ta);
      }
    });

    wrap.appendChild(ta);

    const outWrap = document.createElement("div");
    outWrap.className = "nb-cell-out";
    const outRow = document.createElement("div");
    outRow.className = "nb-row nb-row-out";
    const outPrompt = document.createElement("div");
    outPrompt.className = "nb-prompt nb-prompt-out";
    outPrompt.textContent = "";
    const outMain = document.createElement("div");
    outMain.className = "nb-out-main";
    const pkgEl = document.createElement("pre");
    pkgEl.className = "nb-cell-pkglog hidden";
    const textEl = document.createElement("pre");
    textEl.className = "nb-cell-text";
    const plotsEl = document.createElement("div");
    plotsEl.className = "nb-cell-plots";
    outMain.append(pkgEl, textEl, plotsEl);
    outRow.append(outPrompt, outMain);
    outWrap.append(outRow);

    inRow.append(exec, wrap);
    card.append(head, inRow, outWrap);
    notebookCellsEl.appendChild(card);

    autoResizeCell(ta);
    updateNotebookCellOutput(cell);
    if (focusCellId === cell.id) ta.focus();
  });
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

  const userIndex = convo.messages.length;
  convo.messages.push({ role: "user", content: text });
  convo.updatedAt = Date.now();
  history = convo.messages;
  chatTitle.textContent = convo.title;
  addUserBubble(text, userIndex);
  saveStore();
  streamAssistant(convo);
}

async function streamAssistant(convo) {
  if (controller) return;
  const convoId = convo.id;
  const parts = addMentorBubble();
  const localController = new AbortController();
  controller = localController;
  setStreaming(true);
  let content = "", reasoning = "", aborted = false;

  const wakeTimer = setTimeout(() => {
    if (controller === localController && !content && !reasoning) {
      parts.status.hidden = false;
      scrollBottom();
    }
  }, 2200);

  const slowTimer = setTimeout(() => {
    if (controller === localController && !content && !reasoning) {
      parts.statusText.textContent = "Still waking the coach…";
      scrollBottom();
    }
  }, 12000);

  const stopWake = () => {
    clearTimeout(wakeTimer);
    clearTimeout(slowTimer);
    parts.status.hidden = true;
  };

  const finalize = () => {
    stopWake();
    parts.bubble.classList.remove("streaming");
    const cur = parts.body.querySelector(".cursor");
    if (cur) cur.remove();
    if (!content && !reasoning && !parts.errored && !aborted) {
      parts.body.textContent = "(empty response)";
    }
    const target = conversations.find((c) => c.id === convoId);
    let assistantIndex = -1;
    if (target && (content || reasoning || (!parts.errored && !aborted))) {
      target.messages.push({ role: "assistant", content: content || "(empty response)" });
      assistantIndex = target.messages.length - 1;
      target.updatedAt = Date.now();
      if (currentId === convoId) history = target.messages;
    }
    saveStore();
    if (target && currentId === convoId && assistantIndex >= 0 && !parts.errored) {
      attachMentorActions(parts, assistantIndex);
    }
  };

  try {
    const chatHeaders = { "Content-Type": "application/json" };
    if (appSession) chatHeaders.Authorization = "Bearer " + appSession;
    const res = await fetch(BACKEND_URL + "/api/chat", {
      method: "POST",
      headers: chatHeaders,
      body: JSON.stringify({ messages: convo.messages }),
      signal: localController.signal,
    });

    stopWake();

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
      stopWake();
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
        appendError(parts, ev.message, () => retryConversation(convoId));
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
    stopWake();
    if (err.name === "AbortError") {
      aborted = true;
      parts.body.innerHTML += '<p class="stopped"><em>— stopped —</em></p>';
    } else {
      const message = err.name === "TypeError"
        ? "Could not reach the coach. The server may still be waking up — retry in a few seconds."
        : err.message;
      appendError(parts, message, () => retryConversation(convoId));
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
practiceOpen.onclick = openPractice;
practiceClose.onclick = () => practiceDialog.close();
practiceRun.onclick = runPractice;
practiceReset.onclick = resetPractice;
practiceStop.onclick = () => stopPractice(true);
practiceLangs.forEach((btn) => {
  btn.onclick = () => setPracticeLang(btn.dataset.lang);
});
practiceGitHub.onclick = connectGh;
practicePush.onclick = pushGh;
signOutBtn.onclick = signOutNow;
// ── VS-style Built-in & Object Method IntelliSense for Code Practice ───────
const fn = (name, sig, doc, tag, cursorBack = 1, insert = name + "()") => ({
  name, sig, doc, insert, cursorBack, tag,
});
const prop = (name, sig, doc, tag) => ({
  name, sig, doc, insert: name, cursorBack: 0, tag,
});

const BUILTIN_HINTS = {
  python: [
    fn("abs", "abs(x)", "Return the absolute value of a number.", "built-in"),
    fn("all", "all(iterable)", "Return True if every element in the iterable is truthy.", "built-in"),
    fn("any", "any(iterable)", "Return True if at least one element is truthy.", "built-in"),
    fn("bin", "bin(x)", "Convert an integer to a binary string prefixed with '0b'.", "built-in"),
    fn("bool", "bool(x)", "Convert a value to True or False.", "type"),
    fn("chr", "chr(i)", "Return the Unicode character for integer code point i.", "built-in"),
    prop("collections", "collections", "Specialized container datatypes (Counter, deque, defaultdict).", "module"),
    fn("dict", "dict(**kwargs)", "Create a key-value dictionary.", "type"),
    fn("divmod", "divmod(a, b)", "Return the (quotient, remainder) tuple.", "built-in"),
    fn("enumerate", "enumerate(iterable, start=0)", "Yield (index, item) pairs while iterating.", "built-in"),
    fn("filter", "filter(func, iterable)", "Keep items for which func returns True.", "built-in"),
    fn("float", "float(x)", "Convert a value or string to a floating-point number.", "type"),
    fn("hex", "hex(x)", "Convert an integer to a lowercase hexadecimal string.", "built-in"),
    fn("input", "input(prompt='')", "Read a line of text from standard input.", "built-in"),
    fn("int", "int(x, base=10)", "Convert a value or string to an integer.", "type"),
    fn("isinstance", "isinstance(obj, class_or_tuple)", "Check if an object is an instance of a type.", "built-in"),
    fn("len", "len(obj)", "Return the number of items in a sequence or collection.", "built-in"),
    fn("list", "list(iterable=())", "Create a mutable list.", "type"),
    fn("map", "map(func, iterable)", "Apply a function lazily to every item.", "built-in"),
    prop("math", "math", "Mathematical functions (isqrt, sqrt, ceil, floor, gcd).", "module"),
    fn("max", "max(iterable, key=None)", "Return the largest item in an iterable.", "built-in"),
    fn("min", "min(iterable, key=None)", "Return the smallest item in an iterable.", "built-in"),
    fn("ord", "ord(c)", "Return the integer Unicode code point for a character.", "built-in"),
    fn("pow", "pow(base, exp, mod=None)", "Raise base to exp (optionally modulo mod).", "built-in"),
    fn("print", "print(*values, sep=' ', end='\\n')", "Write values to standard output.", "built-in"),
    fn("range", "range(start, stop, step=1)", "Generate an immutable sequence of integers.", "built-in"),
    fn("reversed", "reversed(seq)", "Return a reverse iterator over a sequence.", "built-in"),
    fn("round", "round(number, ndigits=None)", "Round a number to a given precision.", "built-in"),
    fn("set", "set(iterable=())", "Create a collection of unique hashable items.", "type"),
    fn("sorted", "sorted(iterable, key=None, reverse=False)", "Return a new sorted list from any iterable.", "built-in"),
    fn("str", "str(object='')", "Convert an object to its string representation.", "type"),
    fn("sum", "sum(iterable, start=0)", "Return the sum of numeric items.", "built-in"),
    fn("tuple", "tuple(iterable=())", "Create an immutable tuple.", "type"),
    fn("type", "type(obj)", "Return the type of an object.", "built-in"),
    fn("zip", "zip(*iterables)", "Pair elements across multiple iterables in parallel.", "built-in"),
  ],
  dart: [
    prop("DateTime", "DateTime", "Date and time utilities.", "core"),
    prop("List", "List", "Ordered collection utilities (generate, filled).", "core"),
    prop("double", "double", "Double parsing utilities (parse, tryParse).", "core"),
    prop("int", "int", "Integer parsing utilities (parse, tryParse).", "core"),
    fn("print", "print(Object? object)", "Print an object's string representation to stdout.", "core"),
    prop("stdin", "stdin", "Standard input stream (dart:io).", "dart:io"),
  ],
  flutter: [
    fn("AppBar", "AppBar(title: Text(...))", "Top Material application bar widget.", "widget"),
    fn("Card", "Card(child: ...)", "Material surface card with rounded corners and elevation.", "widget"),
    fn("Center", "Center(child: ...)", "Center a single child widget within itself.", "layout"),
    prop("Colors", "Colors", "Material Design color palette constants.", "style"),
    fn("Column", "Column(children: [...])", "Arrange children vertically in a flex layout.", "layout", 2, "Column(children: [])"),
    fn("Container", "Container(padding: ..., child: ...)", "Convenience widget for painting, sizing, and positioning.", "layout"),
    prop("CrossAxisAlignment", "CrossAxisAlignment", "Align children along the cross axis.", "enum"),
    prop("EdgeInsets", "EdgeInsets", "Padding and margin offsets (all, symmetric, only).", "geometry"),
    fn("ElevatedButton", "ElevatedButton(onPressed: ..., child: ...)", "Material elevated action button.", "input"),
    fn("Expanded", "Expanded(child: ...)", "Expand a child inside a Row or Column to fill space.", "layout"),
    prop("FontWeight", "FontWeight", "Font thickness constants (bold, w500, w600).", "style"),
    fn("Icon", "Icon(Icons.star, size: 24)", "Render a Material glyph icon.", "widget"),
    prop("Icons", "Icons", "Material icon constants.", "widget"),
    prop("ListView", "ListView", "Scrollable list widgets (ListView.builder).", "scroll"),
    prop("MainAxisAlignment", "MainAxisAlignment", "Align children along the main axis.", "enum"),
    fn("MaterialApp", "MaterialApp(home: ...)", "Root widget providing Material theme and navigation.", "widget"),
    fn("Padding", "Padding(padding: ..., child: ...)", "Inset a child widget by the given EdgeInsets.", "layout"),
    fn("Row", "Row(children: [...])", "Arrange children horizontally in a flex layout.", "layout", 2, "Row(children: [])"),
    fn("Scaffold", "Scaffold(appBar: ..., body: ...)", "Implements the basic Material visual layout structure.", "widget"),
    fn("SingleChildScrollView", "SingleChildScrollView(child: ...)", "Make a single overflowing child scrollable.", "scroll"),
    fn("SizedBox", "SizedBox(width: ..., height: ...)", "Fixed-size box or spacer between widgets.", "layout"),
    prop("StatefulWidget", "StatefulWidget", "Widget whose State can change over its lifetime.", "class"),
    prop("StatelessWidget", "StatelessWidget", "Immutable widget without mutable internal state.", "class"),
    fn("Text", "Text('...', style: TextStyle(...))", "Display a run of styled text.", "widget"),
    fn("TextField", "TextField(controller: ..., decoration: ...)", "Material text input field.", "input"),
    fn("TextStyle", "TextStyle(fontSize: ..., fontWeight: ...)", "Define font size, weight, and color for Text.", "style"),
    fn("setState", "setState(() { ... })", "Notify Flutter to rebuild this StatefulWidget.", "state", 2, "setState(() {})"),
  ],
  csharp: [
    prop("Array", "Array", "Static array helpers (Sort, Reverse, IndexOf).", "System"),
    prop("Console", "Console", "Standard input/output (WriteLine, Write, ReadLine).", "System"),
    prop("Convert", "Convert", "Type conversion helpers (ToInt32, ToDouble).", "System"),
    prop("Dictionary", "Dictionary<TKey, TValue>", "Generic key-value hash table.", "Collections", 0, "Dictionary<>()"),
    prop("Enumerable", "Enumerable", "LINQ sequence generators (Range, Repeat).", "LINQ"),
    prop("HashSet", "HashSet<T>", "Generic collection of unique elements.", "Collections", 0, "HashSet<>()"),
    prop("List", "List<T>", "Generic dynamically-sized list.", "Collections", 0, "List<>()"),
    prop("Math", "Math", "Mathematical functions (Max, Min, Abs, Sqrt, Pow).", "System"),
    fn("StringBuilder", "StringBuilder()", "Mutable string buffer for efficient repeated appends.", "System.Text"),
    prop("double", "double", "Double parsing helpers (Parse, TryParse).", "System"),
    prop("int", "int", "32-bit integer parsing helpers (Parse, TryParse).", "System"),
    prop("string", "string", "String helpers (IsNullOrEmpty, Join).", "System"),
  ],
};
