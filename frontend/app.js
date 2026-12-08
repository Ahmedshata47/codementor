/* CodeMentor frontend — plain JS, no build step.
   Streams Server-Sent Events from the FastAPI backend deployed on Render. */

// ── CONFIG ────────────────────────────────────────────────────────────────
const DEFAULT_BACKEND_URL = "https://codementor-api-2ors.onrender.com";
const BACKEND_URL = (() => {
  const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (isLocal) {
    const override = new URLSearchParams(location.search).get("api");
    if (override) {
      try {
        const parsed = new URL(override, location.origin);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return parsed.origin + parsed.pathname.replace(/\/+$/, "");
        }
      } catch (_) {}
    }
  }
  return DEFAULT_BACKEND_URL;
})();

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
const GHOST_MODEL_KEY = "codementor_ghost_model";
const GHOST_RULES_KEY = "codementor_ghost_rules";
const GHOST_MODELS = new Set([
  "default",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
]);
const PYTHON_MODE_KEY = "codementor_python_mode";
const NB_DRAFT_KEY = "codementor_nb_draft_v1";
const PISTON_URL = window.CODEMENTOR_PISTON_URL || "";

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
let ghPushing = false;
try {
  ghSession = sessionStorage.getItem(GH_SESSION_KEY);
} catch (_) {}
let authConfig = { google_client_id: "", google_nonce: "", require_auth: false, github_private_supported: false, groq_configured: false };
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
const practiceAskTutor = document.getElementById("practiceAskTutor");
const practiceIncludeOutput = document.getElementById("practiceIncludeOutput");
const practiceIntro = document.getElementById("practiceIntro");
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
const ghostModelSelect = document.getElementById("ghostModelSelect");
const ghostModeSelect = document.getElementById("ghostModeSelect");
const ghostInstructionsInput = document.getElementById("ghostInstructionsInput");
const ghostRulesReset = document.getElementById("ghostRulesReset");
const ghostRulesHint = practiceRulesPanel ? practiceRulesPanel.querySelector(".rules-hint") : null;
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
  text.textContent = message;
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
  practiceOutput.classList.remove("has-error");
  const previewActive = practicePreview && !practicePreview.classList.contains("hidden");
  if (!previewActive) {
    practiceOutput.classList.remove("hidden");
    if (practiceOutput.parentElement) practiceOutput.parentElement.classList.remove("hidden");
  }
  if (practicePlots) {
    practicePlots.innerHTML = "";
    practicePlots.classList.add("hidden");
  }
  const scrollWrap = practiceOutput.parentElement;
  if (scrollWrap) scrollWrap.scrollTop = 0;
}

function writePracticePkgLog(text) {
  if (!practicePkgLog || !text) return;
  if (practiceOutput && practiceOutput.parentElement) {
    practiceOutput.parentElement.classList.remove("hidden");
  }
  practicePkgLog.classList.remove("hidden");
  practicePkgLog.textContent += text;
  const scrollWrap = practiceOutput.parentElement;
  if (scrollWrap) scrollWrap.scrollTop = scrollWrap.scrollHeight;
}

function writePracticeOutput(text, kind) {
  if (practiceOutput.parentElement) practiceOutput.parentElement.classList.remove("hidden");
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
// the only way to feed input() is to collect the lines up front - the same
// approach the C# runner already uses.
function collectPromptStdin(code) {
  const count = countPythonInputCalls(code);
  if (count <= 0) return "";
  const max = Math.min(20, count);
  const lines = [];
  for (let i = 0; i < max; i++) {
    const label = i === 0
      ? "Program input (Cancel to stop run)"
      : "Program input line " + (i + 1) + " (Cancel to stop run)";
    const value = window.prompt(label);
    if (value === null) return null;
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
    pythonRuntimeInitialized = false;
    if (nbRunningCellId) {
      const cell = nbCells.find((c) => c.id === nbRunningCellId);
      if (cell) {
        cell.text += "Could not start Python. Check your connection and try again.\n";
        cell.isError = true;
        updateNotebookCellOutput(cell);
      }
      const cellEl = notebookCellsEl && notebookCellsEl.querySelector(`[data-cell-id="${nbRunningCellId}"]`);
      if (cellEl) cellEl.classList.remove("is-running");
      nbRunningCellId = null;
      nbRunQueue = [];
    } else {
      writePracticeOutput("Could not start Python. Check your connection and try again.\n", "error");
    }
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
  if (practiceOutput) {
    practiceOutput.classList.toggle("hidden", !show);
    if (practiceOutput.parentElement) {
      practiceOutput.parentElement.classList.toggle("hidden", !show);
    }
  }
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
    if (PISTON_URL) {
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
      pythonRuntimeInitialized = false;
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
  const headers = { Authorization: "Bearer " + ghSession, "Content-Type": "application/json" };
  if (appSession) headers["X-App-Session"] = appSession;
  return headers;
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
  if (practiceGitHub) {
    const label = ghLogin ? ("GitHub: " + ghLogin) : "Connect GitHub";
    const svg = practiceGitHub.querySelector("svg");
    if (svg) {
      practiceGitHub.textContent = "";
      practiceGitHub.append(svg, document.createTextNode(" " + label));
    } else {
      practiceGitHub.textContent = label;
    }
  }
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

async function disconnectGh() {
  if (ghSession) {
    try {
      await fetch(BACKEND_URL + "/auth/github/logout", { method: "POST", headers: ghHeaders() });
    } catch (_) {}
  }
  ghClearSession();
  showPracticeNotice("GitHub disconnected.", "out");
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

function truncateForChat(text, max) {
  const s = String(text || "");
  if (s.length <= max) return s;
  return s.slice(0, max) + "\n...[truncated]";
}

function practiceOutputText() {
  if (isNotebookActive()) {
    const parts = [];
    nbCells.forEach((cell, i) => {
      const out = String(cell.text || "").trim();
      const imgs = Array.isArray(cell.images) ? cell.images.length : 0;
      if (!out && !imgs) return;
      let block = "Cell " + (i + 1) + (cell.exec ? " [In " + cell.exec + "]" : "") + ":";
      if (out) block += "\n" + out;
      if (imgs) block += "\n[" + imgs + " plot image(s) produced]";
      parts.push(block);
    });
    return parts.join("\n\n");
  }
  return String(practiceOutput ? practiceOutput.textContent : "");
}

function askTutorFromPractice() {
  const code = isNotebookActive()
    ? nbCells.map((c, i) => "# Cell " + (i + 1) + "\n" + String(c.code || "")).join("\n\n").trim()
    : String(currentPracticeCode() || "").trim();
  if (!code) {
    setPracticeState("Nothing to send", "error");
    return;
  }
  const lang = practiceLangLabel(practiceLang);
  const includeOut = !practiceIncludeOutput || practiceIncludeOutput.checked;
  const out = includeOut ? String(practiceOutputText() || "").trim() : "";
  const state = isNotebookActive()
    ? (notebookState ? notebookState.textContent.trim() : "")
    : (practiceState ? practiceState.textContent.trim() : "");

  let msg = "I'm working on this " + lang + " code in the CodeMentor practice lab. Please coach me on it (no full solution).\n\n";
  msg += "Code (" + lang + "):\n`\n" + truncateForChat(code, 4000) + "\n`\n";
  if (includeOut && out) {
    msg += "\nOutput" + (state ? " (" + state + ")" : "") + ":\n`\n" + truncateForChat(out, 2000) + "\n`\n";
  } else if (state) {
    msg += "\nStatus: " + state + "\n";
  }
  msg += "\nWhat should I check or improve next?";

  input.value = msg;
  autoResize();
  if (practiceDialog && practiceDialog.open) practiceDialog.close();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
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
  return folder + "/" + (fileName || ghDefaultFileName(lang));
}

function ghFileStorageKey(lang) {
  return GH_FILE_KEY + (lang === "python" && isNotebookActive() ? "python_nb" : lang);
}

function ghIsValidExt(name, lang) {
  const low = String(name || "").trim().toLowerCase();
  if (!low) return false;
  if (lang === "python") {
    return isNotebookActive()
      ? (low.endsWith(".ipynb") || low.endsWith(".py"))
      : low.endsWith(".py");
  }
  if (lang === "csharp") return low.endsWith(".cs");
  return low.endsWith(".dart");
}

function ghDefaultFileName(lang) {
  let last = "";
  const key = ghFileStorageKey(lang);
  try {
    last = localStorage.getItem(key) || "";
  } catch (_) {}
  if (last && ghIsValidExt(last, lang)) return last;
  if (last) {
    try { localStorage.removeItem(key); } catch (_) {}
  }
  if (lang === "python") return isNotebookActive() ? "notebook.ipynb" : "main.py";
  if (lang === "csharp") return "Program.cs";
  return "main.dart";
}

function ghCleanFileName(raw, lang) {
  const isNb = lang === "python" && isNotebookActive();
  const ext = isNb ? ".ipynb" : (lang === "python" ? ".py" : (lang === "csharp" ? ".cs" : ".dart"));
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
  writePracticeOutput(message + (linkUrl ? (linkUrl + "\n") : "\n"), tone === "error" ? "error" : "out");
}

async function pushGh() {
  if (!ghSession) {
    connectGh();
    return;
  }
  if (practiceBusy || ghPushing) return;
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

  let isPrivate = false;
  let repoExists = false;
  ghPushing = true;
  if (practicePush) practicePush.disabled = true;
  try {
    try {
      const repoHeaders = { Authorization: "Bearer " + ghSession };
      if (appSession) repoHeaders["X-App-Session"] = appSession;
      const checkRes = await fetch(BACKEND_URL + "/github/repo?name=" + encodeURIComponent(repo), {
        headers: repoHeaders,
      });
      const checkData = await checkRes.json().catch(() => ({}));
      if (checkRes.status === 401) {
        const detail = String(checkData.detail || "");
        if (detail.toLowerCase().includes("github")) {
          ghClearSession();
          showPracticeNotice("GitHub session expired. Connect again.", "error");
        } else {
          clearAppSession();
          showLoginGate("Sign in again to push to GitHub.", true);
        }
        setPracticeState("Error", "error");
        return;
      }
      if (checkRes.ok && checkData.exists) {
        repoExists = true;
        isPrivate = !!checkData.private;
      } else if (authConfig.github_private_supported) {
        isPrivate = window.confirm(
          'Create "' + repo + '" as a private repository? (Cancel = public)'
        );
      }
    } catch (_) {
      if (authConfig.github_private_supported) {
        isPrivate = window.confirm(
          'Create "' + repo + '" as a private repository? (Cancel = public)'
        );
      }
    }

    const message =
      "Practice " + practiceLangLabel(lang) + (isNotebookActive() ? " Notebook" : "") + " - " + fileName + " - " + new Date().toISOString().slice(0, 10);
    setPracticeState("Pushing...", "busy");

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
      const detail = String(data.detail || "");
      if (detail.toLowerCase().includes("github")) {
        ghClearSession();
        showPracticeNotice("GitHub session expired. Connect again.", "error");
      } else {
        clearAppSession();
        showLoginGate("Sign in again to push to GitHub.", true);
      }
      setPracticeState("Error", "error");
      return;
    }
    if (!res.ok) throw new Error(data.detail || "Push failed.");
    showPracticeNotice("Pushed to ", "ok", data.html_url || "");
    setPracticeState("Pushed", "ok");
  } catch (err) {
    showPracticeNotice(String(err && err.message ? err.message : err), "error");
    setPracticeState("Error", "error");
  } finally {
    ghPushing = false;
    if (practicePush) practicePush.disabled = false;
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
  const gsiConfig = {
    client_id: authConfig.google_client_id,
    callback: onGoogleCredential,
    ux_mode: "redirect",
    login_uri: BACKEND_URL + "/api/auth/google/callback",
  };
  if (authConfig.google_nonce) gsiConfig.nonce = authConfig.google_nonce;
  window.google.accounts.id.initialize(gsiConfig);
  window.google.accounts.id.renderButton(document.getElementById("googleBtn"), {
    theme: "filled_black",
    size: "large",
    text: "signin_with",
    width: 260,
  });
  if (loginWait) loginWait.classList.add("hidden");
}

let _googleScriptPromise = null;
function loadGoogleScript() {
  if (window.google && window.google.accounts) {
    renderGoogleButton();
    return Promise.resolve();
  }
  if (_googleScriptPromise) return _googleScriptPromise;
  _googleScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => { renderGoogleButton(); resolve(); }, { once: true });
      existing.addEventListener('error', () => { _googleScriptPromise = null; showLoginError("Could not load Google sign-in."); reject(new Error('gsi')); }, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => { renderGoogleButton(); resolve(); };
    script.onerror = () => { _googleScriptPromise = null; showLoginError("Could not load Google sign-in."); reject(new Error('gsi')); };
    document.head.appendChild(script);
  });
  return _googleScriptPromise;
}

function clearAppSession() {
  appSession = null;
  try { localStorage.removeItem(APP_SESSION_KEY); } catch (_) {}
  if (userEmail) userEmail.textContent = "";
  updateSignInUi();
}

function showLoginGate(message, isError) {
  if (loginGate) loginGate.classList.remove("hidden");
  if (message) {
    if (isError) showLoginError(message);
    else {
      showLoginError("");
      if (loginWait) {
        loginWait.textContent = message;
        loginWait.classList.remove("hidden");
      }
    }
  } else {
    const hasError = loginError && !loginError.classList.contains("hidden");
    if (loginWait && !hasError) loginWait.classList.remove("hidden");
  }
  if (!authConfig.google_client_id && authConfig.require_auth) {
    showLoginError("Google sign-in is not configured on the server.");
    return;
  }
  loadGoogleScript().catch(() => showLoginError("Could not load Google sign-in."));
}

async function onGoogleCredential(response) {
  showLoginError("");
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credential: response.credential,
        nonce: authConfig.google_nonce || "",
      }),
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
  return true;
}

async function signOutNow() {
  const session = appSession;
  clearAppSession();
  disconnectGh().catch(() => {});
  if (session) {
    fetch(BACKEND_URL + "/api/auth/logout", {
      method: "POST",
      headers: { Authorization: "Bearer " + session },
    }).catch(() => {});
  }
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/config");
    if (res.ok) authConfig = await res.json();
  } catch (_) {}
  showLoginGate();
}

async function initAuth() {
  let configLoaded = false;
  try {
    const res = await fetch(BACKEND_URL + "/api/auth/config");
    if (res.ok) {
      authConfig = await res.json();
      configLoaded = true;
      syncGhostRulesUi();
    }
  } catch (_) {}

  if (!configLoaded) {
    if (loginTitle) loginTitle.textContent = "Can't reach server";
    if (loginWait) loginWait.textContent = "Check your connection and refresh.";
    if (loginError) {
      loginError.textContent = "Could not load sign-in settings from the server.";
      loginError.classList.remove("hidden");
    }
    if (loginGate) loginGate.classList.remove("hidden");
    updateSignInUi();
    return;
  }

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
    if (stdinText === null) {
      if (nbRunningCellId) {
        const cellEl = notebookCellsEl && notebookCellsEl.querySelector(`[data-cell-id="${nbRunningCellId}"]`);
        if (cellEl) cellEl.classList.remove("is-running");
        nbRunningCellId = null;
        nbRunQueue = [];
      }
      setPracticeState("Ready");
      setPracticeBusy(false);
      return;
    }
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

  let renderRaf = 0;
  let dirtyContent = false;
  let dirtyReasoning = false;
  const flushRender = (withCursor) => {
    if (renderRaf) {
      cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    if (dirtyReasoning) {
      parts.details.hidden = false;
      parts.details.open = true;
      parts.thinkBody.textContent = reasoning;
      parts.thinkBody.scrollTop = parts.thinkBody.scrollHeight;
      dirtyReasoning = false;
    }
    if (dirtyContent) {
      parts.body.innerHTML = renderMarkdown(content) + (withCursor ? '<span class="cursor"></span>' : "");
      dirtyContent = false;
    }
    scrollBottom();
  };
  const scheduleRender = () => {
    if (renderRaf) return;
    renderRaf = requestAnimationFrame(() => flushRender(true));
  };

  const finalize = () => {
    stopWake();
    if (!aborted) flushRender(false);
    else if (renderRaf) {
      cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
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
        dirtyReasoning = true;
        scheduleRender();
      } else if (ev.type === "content") {
        content += ev.text;
        dirtyContent = true;
        scheduleRender();
      } else if (ev.type === "error") {
        appendError(parts, ev.message, () => retryConversation(convoId));
      }
    };

    const drainFrames = (flushTail) => {
      buf = buf.replace(/\r\n/g, "\n");
      let idx;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!frame.startsWith("data:")) continue;
        try { handleEvent(JSON.parse(frame.slice(5))); } catch (_) {}
      }
      if (flushTail && buf.trim().startsWith("data:")) {
        try { handleEvent(JSON.parse(buf.trim().slice(5))); } catch (_) {}
        buf = "";
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        buf += decoder.decode();
        drainFrames(true);
        break;
      }
      buf += decoder.decode(value, { stream: true });
      drainFrames(false);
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
if (practiceAskTutor) practiceAskTutor.onclick = askTutorFromPractice;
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

const TYPE_METHODS = {
  python: {
    list: [
      fn("append", "append(item)", "Add an item to the end of the list in place.", "list"),
      fn("clear", "clear()", "Remove all items from the list.", "list", 0),
      fn("copy", "copy()", "Return a shallow copy of the list.", "list", 0),
      fn("count", "count(value)", "Return the number of occurrences of value.", "list"),
      fn("extend", "extend(iterable)", "Append all items from an iterable to the list.", "list"),
      fn("index", "index(value, start=0)", "Return index of first occurrence of value.", "list"),
      fn("insert", "insert(index, item)", "Insert an item before index.", "list"),
      fn("pop", "pop(index=-1)", "Remove and return item at index (default last).", "list"),
      fn("remove", "remove(value)", "Remove first occurrence of value.", "list"),
      fn("reverse", "reverse()", "Reverse the elements of the list in place.", "list", 0),
      fn("sort", "sort(key=None, reverse=False)", "Sort the list in place.", "list"),
    ],
    dict: [
      fn("clear", "clear()", "Remove all items from the dictionary.", "dict", 0),
      fn("copy", "copy()", "Return a shallow copy of the dictionary.", "dict", 0),
      fn("fromkeys", "fromkeys(iterable, value=None)", "Create a new dictionary with keys from iterable.", "dict"),
      fn("get", "get(key, default=None)", "Return value for key if present, else default.", "dict"),
      fn("items", "items()", "Return a view of (key, value) pairs.", "dict", 0),
      fn("keys", "keys()", "Return a view of the dictionary's keys.", "dict", 0),
      fn("pop", "pop(key, default)", "Remove key and return its value.", "dict"),
      fn("popitem", "popitem()", "Remove and return the last (key, value) pair.", "dict", 0),
      fn("setdefault", "setdefault(key, default=None)", "Get key value, or insert default if missing.", "dict"),
      fn("update", "update(other)", "Update dictionary with key-value pairs from other.", "dict"),
      fn("values", "values()", "Return a view of the dictionary's values.", "dict", 0),
    ],
    set: [
      fn("add", "add(elem)", "Add an element to the set.", "set"),
      fn("clear", "clear()", "Remove all elements from the set.", "set", 0),
      fn("copy", "copy()", "Return a shallow copy of the set.", "set", 0),
      fn("difference", "difference(*others)", "Return elements in this set not in others.", "set"),
      fn("discard", "discard(elem)", "Remove elem if present without raising KeyError.", "set"),
      fn("intersection", "intersection(*others)", "Return elements common to all sets.", "set"),
      fn("issubset", "issubset(other)", "Return True if every element is in other.", "set"),
      fn("issuperset", "issuperset(other)", "Return True if this set contains every element of other.", "set"),
      fn("pop", "pop()", "Remove and return an arbitrary set element.", "set", 0),
      fn("remove", "remove(elem)", "Remove elem (raises KeyError if missing).", "set"),
      fn("symmetric_difference", "symmetric_difference(other)", "Return elements in either set, not both.", "set"),
      fn("union", "union(*others)", "Return a new set with elements from all sets.", "set"),
      fn("update", "update(*others)", "Add elements from all others into this set.", "set"),
    ],
    str: [
      fn("capitalize", "capitalize()", "Return copy with first character capitalized.", "str", 0),
      fn("count", "count(sub, start=0)", "Count non-overlapping occurrences of sub.", "str"),
      fn("endswith", "endswith(suffix)", "Return True if string ends with suffix.", "str"),
      fn("find", "find(sub, start=0)", "Return lowest index of sub, or -1 if not found.", "str"),
      fn("format", "format(*args, **kwargs)", "Format string placeholders.", "str"),
      fn("index", "index(sub, start=0)", "Like find(), but raises ValueError if missing.", "str"),
      fn("isalnum", "isalnum()", "Return True if all characters are alphanumeric.", "str", 0),
      fn("isalpha", "isalpha()", "Return True if all characters are alphabetic.", "str", 0),
      fn("isdigit", "isdigit()", "Return True if all characters are digits.", "str", 0),
      fn("islower", "islower()", "Return True if cased characters are lowercase.", "str", 0),
      fn("isspace", "isspace()", "Return True if all characters are whitespace.", "str", 0),
      fn("isupper", "isupper()", "Return True if cased characters are uppercase.", "str", 0),
      fn("join", "join(iterable)", "Concatenate strings using this string as separator.", "str"),
      fn("lower", "lower()", "Return a copy converted to lowercase.", "str", 0),
      fn("lstrip", "lstrip(chars=None)", "Strip leading whitespace or chars.", "str", 0),
      fn("replace", "replace(old, new, count=-1)", "Return a copy with old replaced by new.", "str"),
      fn("rfind", "rfind(sub)", "Return highest index of sub, or -1.", "str"),
      fn("rstrip", "rstrip(chars=None)", "Strip trailing whitespace or chars.", "str", 0),
      fn("split", "split(sep=None, maxsplit=-1)", "Split string into a list of substrings.", "str"),
      fn("splitlines", "splitlines(keepends=False)", "Split string at line boundaries.", "str", 0),
      fn("startswith", "startswith(prefix)", "Return True if string starts with prefix.", "str"),
      fn("strip", "strip(chars=None)", "Strip leading and trailing whitespace or chars.", "str", 0),
      fn("title", "title()", "Return titlecased version of the string.", "str", 0),
      fn("upper", "upper()", "Return a copy converted to uppercase.", "str", 0),
      fn("zfill", "zfill(width)", "Pad numeric string on the left with zeros.", "str"),
    ],
    tuple: [
      fn("count", "count(value)", "Return number of occurrences of value.", "tuple"),
      fn("index", "index(value, start=0)", "Return first index of value.", "tuple"),
    ],
    deque: [
      fn("append", "append(x)", "Add x to the right side of the deque.", "deque"),
      fn("appendleft", "appendleft(x)", "Add x to the left side of the deque.", "deque"),
      fn("clear", "clear()", "Remove all elements from the deque.", "deque", 0),
      fn("copy", "copy()", "Create a shallow copy of the deque.", "deque", 0),
      fn("count", "count(x)", "Count deque elements equal to x.", "deque"),
      fn("extend", "extend(iterable)", "Extend right side with elements from iterable.", "deque"),
      fn("extendleft", "extendleft(iterable)", "Extend left side with elements from iterable.", "deque"),
      fn("pop", "pop()", "Remove and return an element from the right side.", "deque", 0),
      fn("popleft", "popleft()", "Remove and return an element from the left side.", "deque", 0),
      fn("reverse", "reverse()", "Reverse elements of the deque in place.", "deque", 0),
      fn("rotate", "rotate(n=1)", "Rotate the deque n steps to the right.", "deque"),
    ],
  },
  dart: {
    List: [
      fn("add", "add(value)", "Append value to the end of the list.", "List"),
      fn("addAll", "addAll(iterable)", "Append all elements of iterable to the list.", "List"),
      fn("any", "any((e) => bool)", "Check if at least one element matches.", "Iterable"),
      fn("clear", "clear()", "Remove all objects from this list.", "List", 0),
      fn("contains", "contains(element)", "Return true if the element is present.", "Iterable"),
      fn("every", "every((e) => bool)", "Check if all elements satisfy the predicate.", "Iterable"),
      fn("firstWhere", "firstWhere((e) => bool)", "Return the first element matching the predicate.", "Iterable"),
      fn("fold", "fold(init, (acc, e) => ...)", "Combine elements starting from an initial value.", "Iterable"),
      fn("forEach", "forEach((e) => ...)", "Invoke a callback for each element.", "Iterable"),
      fn("indexOf", "indexOf(element, [start = 0])", "Return first index of element, or -1.", "List"),
      fn("insert", "insert(index, element)", "Insert element at position index.", "List"),
      prop("isEmpty", "isEmpty", "True if this collection has no elements.", "Iterable"),
      prop("isNotEmpty", "isNotEmpty", "True if this collection has at least one element.", "Iterable"),
      fn("join", "join([separator = ''])", "Join elements into a String.", "Iterable"),
      prop("length", "length", "Number of objects in this list.", "List"),
      fn("map", "map((e) => ...)", "Transform each element lazily into a new Iterable.", "Iterable"),
      fn("reduce", "reduce((a, b) => ...)", "Combine elements of a non-empty iterable.", "Iterable"),
      fn("remove", "remove(value)", "Remove first occurrence of value.", "List"),
      fn("removeAt", "removeAt(index)", "Remove and return object at index.", "List"),
      fn("removeLast", "removeLast()", "Remove and return the last object in the list.", "List", 0),
      prop("reversed", "reversed", "An Iterable of the objects in reverse order.", "List"),
      fn("sort", "sort([compare])", "Sort this list in place.", "List"),
      fn("toList", "toList()", "Create a List containing the elements.", "Iterable", 0),
      fn("toSet", "toSet()", "Create a Set containing the unique elements.", "Iterable", 0),
      fn("where", "where((e) => bool)", "Filter elements matching a predicate.", "Iterable"),
    ],
    Map: [
      fn("addAll", "addAll(other)", "Add all key/value pairs of other to this map.", "Map"),
      fn("clear", "clear()", "Remove all entries from the map.", "Map", 0),
      fn("containsKey", "containsKey(key)", "Return true if this map contains the given key.", "Map"),
      fn("containsValue", "containsValue(value)", "Return true if this map contains the given value.", "Map"),
      prop("entries", "entries", "Iterable of MapEntry<K, V> pairs.", "Map"),
      fn("forEach", "forEach((k, v) => ...)", "Apply callback to each key-value pair.", "Map"),
      prop("keys", "keys", "Iterable of all keys in this map.", "Map"),
      prop("length", "length", "Number of key/value pairs in the map.", "Map"),
      fn("putIfAbsent", "putIfAbsent(key, () => val)", "Look up key or compute and store its value.", "Map"),
      fn("remove", "remove(key)", "Remove key and its value from the map.", "Map"),
      fn("update", "update(key, (v) => ...)", "Update value for the provided key.", "Map"),
      prop("values", "values", "Iterable of all values in this map.", "Map"),
    ],
    Set: [
      fn("add", "add(value)", "Add value to the set.", "Set"),
      fn("addAll", "addAll(elements)", "Add all elements to this set.", "Set"),
      fn("clear", "clear()", "Remove all elements from the set.", "Set", 0),
      fn("contains", "contains(value)", "Return true if value is in the set.", "Set"),
      fn("difference", "difference(other)", "Return elements in this set not in other.", "Set"),
      fn("intersection", "intersection(other)", "Return elements common to both sets.", "Set"),
      prop("length", "length", "Number of elements in the set.", "Set"),
      fn("remove", "remove(value)", "Remove value from the set.", "Set"),
      fn("toList", "toList()", "Create a List from the set elements.", "Set", 0),
      fn("union", "union(other)", "Return a new set with all elements from both sets.", "Set"),
    ],
    String: [
      fn("contains", "contains(pattern)", "Return true if string contains pattern.", "String"),
      fn("endsWith", "endsWith(other)", "Return true if string ends with other.", "String"),
      fn("indexOf", "indexOf(pattern)", "Return index of first match, or -1.", "String"),
      prop("isEmpty", "isEmpty", "True if this string is empty.", "String"),
      prop("isNotEmpty", "isNotEmpty", "True if this string is not empty.", "String"),
      prop("length", "length", "The number of UTF-16 code units.", "String"),
      fn("padLeft", "padLeft(width, [padding = ' '])", "Pad string on the left to width.", "String"),
      fn("replaceAll", "replaceAll(from, replace)", "Replace all substrings matching from.", "String"),
      fn("split", "split(pattern)", "Split string into a List<String>.", "String"),
      fn("startsWith", "startsWith(pattern)", "Return true if string starts with pattern.", "String"),
      fn("substring", "substring(start, [end])", "Return substring from start to end.", "String"),
      fn("toLowerCase", "toLowerCase()", "Convert all characters to lowercase.", "String", 0),
      fn("toUpperCase", "toUpperCase()", "Convert all characters to uppercase.", "String", 0),
      fn("trim", "trim()", "Strip leading and trailing whitespace.", "String", 0),
    ],
  },
  csharp: {
    List: [
      fn("Add", "Add(item)", "Add an object to the end of the List<T>.", "List"),
      fn("AddRange", "AddRange(collection)", "Add elements of a collection to the end.", "List"),
      fn("All", "All(x => bool)", "Determine whether all elements satisfy a condition.", "LINQ"),
      fn("Any", "Any(x => bool)", "Determine whether any element satisfies a condition.", "LINQ"),
      fn("Clear", "Clear()", "Remove all elements from the List<T>.", "List", 0),
      fn("Contains", "Contains(item)", "Determine whether an element is in the List<T>.", "List"),
      prop("Count", "Count", "Number of elements contained in the List<T>.", "List"),
      fn("Find", "Find(x => bool)", "Search for first element matching predicate.", "List"),
      fn("FirstOrDefault", "FirstOrDefault()", "Return first element or default value if empty.", "LINQ", 0),
      fn("IndexOf", "IndexOf(item)", "Return zero-based index of first occurrence.", "List"),
      fn("Insert", "Insert(index, item)", "Insert an element at the specified index.", "List"),
      fn("OrderBy", "OrderBy(x => key)", "Sort elements in ascending order by key.", "LINQ"),
      fn("Remove", "Remove(item)", "Remove first occurrence of a specific object.", "List"),
      fn("RemoveAt", "RemoveAt(index)", "Remove the element at the specified index.", "List"),
      fn("Reverse", "Reverse()", "Reverse the order of elements in place.", "List", 0),
      fn("Select", "Select(x => ...)", "Project each element into a new form.", "LINQ"),
      fn("Sort", "Sort()", "Sort the elements in the List<T> in place.", "List", 0),
      fn("Sum", "Sum()", "Compute the sum of numeric values.", "LINQ", 0),
      fn("ToArray", "ToArray()", "Copy elements of the List<T> to a new array.", "List", 0),
      fn("Where", "Where(x => bool)", "Filter a sequence based on a predicate.", "LINQ"),
    ],
    Dictionary: [
      fn("Add", "Add(key, value)", "Add the specified key and value to the dictionary.", "Dictionary"),
      fn("Clear", "Clear()", "Remove all keys and values.", "Dictionary", 0),
      fn("ContainsKey", "ContainsKey(key)", "Determine whether the dictionary contains key.", "Dictionary"),
      fn("ContainsValue", "ContainsValue(value)", "Determine whether the dictionary contains value.", "Dictionary"),
      prop("Count", "Count", "Number of key/value pairs in the dictionary.", "Dictionary"),
      prop("Keys", "Keys", "Collection containing the keys.", "Dictionary"),
      fn("Remove", "Remove(key)", "Remove the value with the specified key.", "Dictionary"),
      fn("TryGetValue", "TryGetValue(key, out value)", "Safely get value associated with key.", "Dictionary"),
      prop("Values", "Values", "Collection containing the values.", "Dictionary"),
    ],
    HashSet: [
      fn("Add", "Add(item)", "Add an element to the set.", "HashSet"),
      fn("Clear", "Clear()", "Remove all elements from the HashSet<T>.", "HashSet", 0),
      fn("Contains", "Contains(item)", "Determine whether the set contains item.", "HashSet"),
      prop("Count", "Count", "Number of elements in the set.", "HashSet"),
      fn("ExceptWith", "ExceptWith(other)", "Remove all elements in other from this set.", "HashSet"),
      fn("IntersectWith", "IntersectWith(other)", "Keep only elements also in other.", "HashSet"),
      fn("Remove", "Remove(item)", "Remove the specified element from the set.", "HashSet"),
      fn("UnionWith", "UnionWith(other)", "Add all elements from other to this set.", "HashSet"),
    ],
    String: [
      fn("Contains", "Contains(value)", "Return true if substring occurs within this string.", "String"),
      fn("EndsWith", "EndsWith(value)", "Check if the end of this string matches value.", "String"),
      fn("IndexOf", "IndexOf(value)", "Report zero-based index of first occurrence.", "String"),
      prop("Length", "Length", "Number of characters in the current string.", "String"),
      fn("Replace", "Replace(oldValue, newValue)", "Return a new string with occurrences replaced.", "String"),
      fn("Split", "Split(separator)", "Split string into an array of substrings.", "String"),
      fn("StartsWith", "StartsWith(value)", "Check if the start of this string matches value.", "String"),
      fn("Substring", "Substring(startIndex, length)", "Extract a substring from this instance.", "String"),
      fn("ToLower", "ToLower()", "Return a copy converted to lowercase.", "String", 0),
      fn("ToUpper", "ToUpper()", "Return a copy converted to uppercase.", "String", 0),
      fn("Trim", "Trim()", "Remove leading and trailing whitespace.", "String", 0),
    ],
    Array: [
      fn("Any", "Any(x => bool)", "Determine whether any element satisfies a condition.", "LINQ"),
      fn("Contains", "Contains(item)", "Determine whether the array contains item.", "LINQ"),
      prop("Length", "Length", "Total number of elements in the array.", "Array"),
      fn("OrderBy", "OrderBy(x => key)", "Return sequence sorted ascending by key.", "LINQ"),
      fn("Select", "Select(x => ...)", "Project each element into a new form.", "LINQ"),
      fn("Sum", "Sum()", "Compute the sum of numeric values.", "LINQ", 0),
      fn("Where", "Where(x => bool)", "Filter elements based on a predicate.", "LINQ"),
    ],
    StringBuilder: [
      fn("Append", "Append(value)", "Append the string representation of value.", "StringBuilder"),
      fn("AppendLine", "AppendLine(value)", "Append value followed by a line terminator.", "StringBuilder"),
      fn("Clear", "Clear()", "Remove all characters from the StringBuilder.", "StringBuilder", 0),
      fn("Insert", "Insert(index, value)", "Insert string at the specified character position.", "StringBuilder"),
      prop("Length", "Length", "Current number of characters in this instance.", "StringBuilder"),
      fn("Replace", "Replace(oldValue, newValue)", "Replace all occurrences of oldValue.", "StringBuilder"),
      fn("ToString", "ToString()", "Convert the value to a string.", "StringBuilder", 0),
    ],
  },
};

const STATIC_MEMBERS = {
  python: {
    math: [
      fn("ceil", "ceil(x)", "Smallest integer greater than or equal to x.", "math"),
      fn("comb", "comb(n, k)", "Number of ways to choose k items from n without order.", "math"),
      prop("e", "e", "Euler's mathematical constant (~2.71828).", "math"),
      fn("fabs", "fabs(x)", "Return the absolute value of float x.", "math"),
      fn("factorial", "factorial(n)", "Return n factorial as an integer.", "math"),
      fn("floor", "floor(x)", "Largest integer less than or equal to x.", "math"),
      fn("gcd", "gcd(*integers)", "Greatest common divisor of the integer arguments.", "math"),
      prop("inf", "inf", "Floating-point positive infinity.", "math"),
      fn("isqrt", "isqrt(n)", "Exact integer floor square root of non-negative int n.", "math"),
      fn("lcm", "lcm(*integers)", "Least common multiple of the integer arguments.", "math"),
      fn("log", "log(x, base=e)", "Logarithm of x to the given base.", "math"),
      fn("perm", "perm(n, k=None)", "Number of ways to choose k items from n with order.", "math"),
      prop("pi", "pi", "Mathematical constant pi (~3.14159).", "math"),
      fn("pow", "pow(x, y)", "Return x raised to the power y as float.", "math"),
      fn("sqrt", "sqrt(x)", "Return the floating-point square root of x.", "math"),
    ],
    collections: [
      fn("Counter", "Counter(iterable)", "Count hashable items into a frequency map.", "collections"),
      fn("OrderedDict", "OrderedDict()", "Dictionary subclass remembering insertion order.", "collections"),
      fn("defaultdict", "defaultdict(default_factory)", "Dictionary that auto-initializes missing keys.", "collections"),
      fn("deque", "deque(iterable=())", "Double-ended queue with O(1) appends and pops.", "collections"),
      fn("namedtuple", "namedtuple(typename, field_names)", "Factory for tuple subclasses with named fields.", "collections"),
    ],
  },
  dart: {
    stdin: [
      fn("readLineSync", "readLineSync()", "Read one line synchronously from standard input.", "dart:io", 0),
    ],
    int: [
      fn("parse", "parse(String source)", "Parse a string as an integer (throws on invalid).", "int"),
      fn("tryParse", "tryParse(String source)", "Parse an integer or return null if invalid.", "int"),
    ],
    double: [
      fn("parse", "parse(String source)", "Parse a string as a double.", "double"),
      fn("tryParse", "tryParse(String source)", "Parse a double or return null if invalid.", "double"),
    ],
    List: [
      fn("filled", "filled(length, fill)", "Create a fixed-length list with a fill value.", "List"),
      fn("from", "from(elements)", "Create a list containing all elements.", "List"),
      fn("generate", "generate(length, (i) => ...)", "Generate a list of given length by index.", "List"),
    ],
    DateTime: [
      fn("now", "now()", "Construct a DateTime for the current local time.", "DateTime", 0),
      fn("parse", "parse(formattedString)", "Construct a DateTime from an ISO-8601 string.", "DateTime"),
    ],
  },
  flutter: {
    EdgeInsets: [
      fn("all", "all(double value)", "Equal insets on all four sides.", "geometry"),
      fn("fromLTRB", "fromLTRB(l, t, r, b)", "Offsets from left, top, right, and bottom.", "geometry"),
      fn("only", "only(left: ..., top: ...)", "Insets for specific sides only.", "geometry"),
      fn("symmetric", "symmetric(horizontal: ..., vertical: ...)", "Symmetrical horizontal and vertical insets.", "geometry"),
      prop("zero", "zero", "An EdgeInsets with zero offsets on all sides.", "geometry"),
    ],
    ListView: [
      fn("builder", "builder(itemCount: ..., itemBuilder: ...)", "Lazily build a scrollable list of items.", "scroll"),
      fn("separated", "separated(itemCount: ..., separatorBuilder: ..., itemBuilder: ...)", "Scrollable list with separators between items.", "scroll"),
    ],
    MainAxisAlignment: [
      prop("center", "center", "Place children as close to the middle as possible.", "enum"),
      prop("end", "end", "Place children as close to the end as possible.", "enum"),
      prop("spaceAround", "spaceAround", "Place free space evenly between and around children.", "enum"),
      prop("spaceBetween", "spaceBetween", "Place free space evenly between and around children.", "enum"),
      prop("spaceEvenly", "spaceEvenly", "Place free space evenly before, between, and after.", "enum"),
      prop("start", "start", "Place children as close to the start as possible.", "enum"),
    ],
    CrossAxisAlignment: [
      prop("baseline", "baseline", "Align children along their baseline.", "enum"),
      prop("center", "center", "Align children in the center along cross axis.", "enum"),
      prop("end", "end", "Align children at the end of the cross axis.", "enum"),
      prop("start", "start", "Align children at the start of the cross axis.", "enum"),
      prop("stretch", "stretch", "Stretch children to fill the cross axis.", "enum"),
    ],
    Colors: [
      prop("amber", "amber", "Material amber color.", "Colors"),
      prop("black", "black", "Completely opaque black.", "Colors"),
      prop("blue", "blue", "Material blue primary color.", "Colors"),
      prop("green", "green", "Material green primary color.", "Colors"),
      prop("grey", "grey", "Material grey primary color.", "Colors"),
      prop("orange", "orange", "Material orange primary color.", "Colors"),
      prop("red", "red", "Material red primary color.", "Colors"),
      prop("teal", "teal", "Material teal primary color.", "Colors"),
      prop("transparent", "transparent", "Completely invisible.", "Colors"),
      prop("white", "white", "Completely opaque white.", "Colors"),
    ],
    Icons: [
      prop("add", "add", "Plus / add icon.", "Icons"),
      prop("arrow_back", "arrow_back", "Back arrow icon.", "Icons"),
      prop("check", "check", "Checkmark icon.", "Icons"),
      prop("close", "close", "Close X icon.", "Icons"),
      prop("delete", "delete", "Trash / delete icon.", "Icons"),
      prop("edit", "edit", "Pencil / edit icon.", "Icons"),
      prop("home", "home", "Home icon.", "Icons"),
      prop("menu", "menu", "Hamburger menu icon.", "Icons"),
      prop("person", "person", "Person / profile icon.", "Icons"),
      prop("search", "search", "Magnifying glass search icon.", "Icons"),
      prop("settings", "settings", "Gear / settings icon.", "Icons"),
      prop("star", "star", "Filled star icon.", "Icons"),
    ],
    FontWeight: [
      prop("bold", "bold", "Bold weight (w700).", "FontWeight"),
      prop("normal", "normal", "Regular weight (w400).", "FontWeight"),
      prop("w500", "w500", "Medium weight.", "FontWeight"),
      prop("w600", "w600", "Semi-bold weight.", "FontWeight"),
      prop("w700", "w700", "Bold weight.", "FontWeight"),
    ],
  },
  csharp: {
    Console: [
      fn("Read", "Read()", "Read the next character from standard input.", "Console", 0),
      fn("ReadLine", "ReadLine()", "Read the next line of characters from stdin.", "Console", 0),
      fn("Write", "Write(value)", "Write a value to stdout without a trailing newline.", "Console"),
      fn("WriteLine", "WriteLine(value)", "Write a value followed by a newline to stdout.", "Console"),
    ],
    Math: [
      fn("Abs", "Abs(value)", "Return the absolute value of a number.", "Math"),
      fn("Ceiling", "Ceiling(d)", "Smallest integral value >= d.", "Math"),
      fn("Floor", "Floor(d)", "Largest integral value <= d.", "Math"),
      fn("Max", "Max(val1, val2)", "Return the larger of two numbers.", "Math"),
      fn("Min", "Min(val1, val2)", "Return the smaller of two numbers.", "Math"),
      fn("Pow", "Pow(x, y)", "Raise x to the power y.", "Math"),
      fn("Round", "Round(d)", "Round a value to the nearest integer.", "Math"),
      fn("Sqrt", "Sqrt(d)", "Return the square root of a number.", "Math"),
    ],
    Array: [
      fn("IndexOf", "IndexOf(array, value)", "Search for value and return its first index.", "Array"),
      fn("Reverse", "Reverse(array)", "Reverse the order of elements in an array.", "Array"),
      fn("Sort", "Sort(array)", "Sort the elements of a one-dimensional array in place.", "Array"),
    ],
    Enumerable: [
      fn("Range", "Range(start, count)", "Generate a sequence of integral numbers.", "LINQ"),
      fn("Repeat", "Repeat(element, count)", "Generate a sequence containing one repeated value.", "LINQ"),
    ],
    string: [
      fn("IsNullOrEmpty", "IsNullOrEmpty(value)", "Check whether a string is null or empty.", "string"),
      fn("IsNullOrWhiteSpace", "IsNullOrWhiteSpace(value)", "Check if a string is null, empty, or whitespace.", "string"),
      fn("Join", "Join(separator, values)", "Join elements of a sequence with a separator.", "string"),
    ],
    int: [
      fn("Parse", "Parse(s)", "Convert a string to a 32-bit integer.", "int"),
      fn("TryParse", "TryParse(s, out int result)", "Safely parse an int without throwing.", "int"),
    ],
    double: [
      fn("Parse", "Parse(s)", "Convert a string to a double-precision float.", "double"),
      fn("TryParse", "TryParse(s, out double result)", "Safely parse a double without throwing.", "double"),
    ],
    Convert: [
      fn("ToDouble", "ToDouble(value)", "Convert value to double.", "Convert"),
      fn("ToInt32", "ToInt32(value)", "Convert a base type or string to a 32-bit integer.", "Convert"),
      fn("ToString", "ToString(value)", "Convert value to its string representation.", "Convert"),
    ],
  },
};
STATIC_MEMBERS.flutter = Object.assign({}, STATIC_MEMBERS.dart, STATIC_MEMBERS.flutter);
TYPE_METHODS.flutter = TYPE_METHODS.dart;
BUILTIN_HINTS.flutter = BUILTIN_HINTS.flutter.concat(
  BUILTIN_HINTS.dart.filter((d) => !BUILTIN_HINTS.flutter.some((f) => f.name === d.name))
);

let practiceHintsEnabled = (() => {
  try { return localStorage.getItem(PRACTICE_HINTS_KEY) !== "0"; } catch (_) { return true; }
})();
let suggestItems = [];
let suggestIndex = 0;
let suggestPrefixLen = 0;
let suggestMirror = null;
let suggestRequestId = 0;
let suggestDynamicItems = [];
let suggestDynamicKey = "";
let suggestTimer = null;
let pythonRuntimeInitialized = false;

function syncHintsToggle() {
  if (!practiceHintsToggle) return;
  practiceHintsToggle.classList.toggle("is-on", practiceHintsEnabled);
  practiceHintsToggle.setAttribute("aria-pressed", practiceHintsEnabled ? "true" : "false");
  practiceHintsToggle.textContent = "";
  const dot = document.createElement("span");
  dot.className = "hints-dot";
  dot.setAttribute("aria-hidden", "true");
  practiceHintsToggle.append(dot, document.createTextNode(practiceHintsEnabled ? "Built-in hints: On" : "Built-in hints: Off"));
  if (!practiceHintsEnabled) {
    hideSuggest();
    clearGhost();
  }
}

function inferExprType(expr, lang, vars) {
  const e = expr.trim();
  if (!e) return null;
  if (lang === "python") {
    if (/^\[/.test(e) || /^(?:list|sorted)\s*\(/.test(e) || /\.(?:split|splitlines)\s*\([^)]*\)$/.test(e)) return "list";
    if (/^(?:dict|Counter|collections\.Counter|defaultdict|collections\.defaultdict)\s*\(/.test(e)) return "dict";
    if (/^set\s*\(/.test(e)) return "set";
    if (/^(?:deque|collections\.deque)\s*\(/.test(e)) return "deque";
    if (/^tuple\s*\(/.test(e)) return "tuple";
    if (/^\{[\s\S]*\}$/.test(e)) return e === "{}" || e.includes(":") ? "dict" : "set";
    if (/^(?:[fFrRbBuU]{0,2}["'])|^(?:str|input)\s*\(/.test(e) || /\.(?:strip|lstrip|rstrip|lower|upper|title|replace|join)\s*\([^)]*\)$/.test(e)) return "str";
    if (/^\([^)]*,[^)]*\)$/.test(e) || e === "()") return "tuple";
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(e) && vars && vars[e]) return vars[e];
    return null;
  }
  if (lang === "dart" || lang === "flutter") {
    if (/^\[/.test(e) || /^List\b/.test(e) || /\.toList\s*\(\)$/.test(e) || /\.split\s*\(/.test(e)) return "List";
    if (/^Set\b|^<[A-Za-z0-9_,\s]+>\{/.test(e) || /\.toSet\s*\(\)$/.test(e)) return "Set";
    if (/^\{/.test(e) || /^Map\b/.test(e)) return e.includes(":") || e === "{}" ? "Map" : "Set";
    if (/^["']/.test(e) || /^String\b/.test(e) || /\.trim\s*\(\)$/.test(e) || /stdin\.readLineSync\s*\(\)$/.test(e)) return "String";
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(e) && vars && vars[e]) return vars[e];
    return null;
  }
  if (lang === "csharp") {
    if (/^new\s+List\b/.test(e) || /\.ToList\s*\(\)$/.test(e)) return "List";
    if (/^new\s+Dictionary\b/.test(e)) return "Dictionary";
    if (/^new\s+HashSet\b/.test(e)) return "HashSet";
    if (/^new\s+StringBuilder\b/.test(e)) return "StringBuilder";
    if (/^new\s+[A-Za-z0-9_]+\s*\[/.test(e) || /\.Split\s*\(/.test(e) || /\.ToArray\s*\(\)$/.test(e)) return "Array";
    if (/^["$@]*["]/.test(e) || /Console\.ReadLine\s*\(\)$/.test(e) || /\.(?:Trim|ToLower|ToUpper|Substring|Replace)\s*\([^)]*\)$/.test(e)) return "String";
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(e) && vars && vars[e]) return vars[e];
    return null;
  }
  return null;
}

function inferCodeSymbols(code, lang) {
  const vars = {};
  const defs = new Map();
  const lines = code.split(/\r?\n/);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;

    if (lang === "python") {
      const defM = line.match(/^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (defM) defs.set(defM[1], fn(defM[1], `${defM[1]}()`, "Function defined in your code.", "def"));
      const classM = line.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*[:(]/);
      if (classM) defs.set(classM[1], fn(classM[1], `${classM[1]}()`, "Class defined in your code.", "class"));
      const importM = line.match(/^import\s+(.+)$/);
      if (importM) {
        importM[1].split(",").forEach((part) => {
          const m = part.trim().match(/^([A-Za-z_][A-Za-z0-9_.]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/);
          if (!m) return;
          const mod = m[1];
          const alias = m[2] || mod.split(".")[0];
          defs.set(alias, prop(alias, alias, `Imported module ${mod}.`, "module"));
          vars[alias] = "__module__";
        });
      }
      const fromM = line.match(/^from\s+([A-Za-z_][A-Za-z0-9_.]*)\s+import\s+(.+)$/);
      if (fromM && fromM[2].trim() !== "*") {
        fromM[2].split(",").forEach((part) => {
          const m = part.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/);
          if (!m) return;
          const name = m[2] || m[1];
          defs.set(name, prop(name, name, `Imported from ${fromM[1]}.`, "import"));
        });
      }
      const annM = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(list|dict|set|str|tuple)\b/i);
      if (annM) {
        const t = annM[2].toLowerCase();
        vars[annM[1]] = t;
        defs.set(annM[1], prop(annM[1], `${annM[1]}: ${t}`, `Local ${t} variable.`, t));
      }
      const assignM = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.+)$/);
      if (assignM) {
        const [, name, rhs] = assignM;
        const inferred = inferExprType(rhs, lang, vars);
        if (inferred) vars[name] = inferred;
        defs.set(name, prop(name, inferred ? `${name}: ${inferred}` : name, inferred ? `Local ${inferred} variable.` : "Variable defined in your code.", inferred || "var"));
      }
      const forM = line.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+(.+):?$/);
      if (forM) defs.set(forM[1], prop(forM[1], forM[1], "Loop variable.", "var"));
    } else if (lang === "dart" || lang === "flutter") {
      const typedM = line.match(/^(?:final\s+|const\s+)?(List|Map|Set|String)\b(?:<[^>]+>)?\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=(?!=)|;)/);
      if (typedM) {
        vars[typedM[2]] = typedM[1];
        defs.set(typedM[2], prop(typedM[2], `${typedM[1]} ${typedM[2]}`, `Local ${typedM[1]} variable.`, typedM[1]));
      }
      const varM = line.match(/^(?:var|final|const)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.+?);?$/);
      if (varM) {
        const inferred = inferExprType(varM[2], lang, vars);
        if (inferred) vars[varM[1]] = inferred;
        defs.set(varM[1], prop(varM[1], inferred ? `${inferred} ${varM[1]}` : varM[1], inferred ? `Local ${inferred} variable.` : "Variable defined in your code.", inferred || "var"));
      }
    } else if (lang === "csharp") {
      const typedM = line.match(/^(?:(List|Dictionary|HashSet|StringBuilder)\b(?:<[^>]+>)?|(string)\b|([A-Za-z_][A-Za-z0-9_]*\s*\[\s*\]))\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=(?!=)|;)/);
      if (typedM) {
        const t = typedM[1] ? typedM[1] : typedM[2] ? "String" : "Array";
        const name = typedM[4];
        vars[name] = t;
        defs.set(name, prop(name, `${t} ${name}`, `Local ${t} variable.`, t));
      }
      const varM = line.match(/^var\s+([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*(.+?);?$/);
      if (varM) {
        const inferred = inferExprType(varM[2], lang, vars);
        if (inferred) vars[varM[1]] = inferred;
        defs.set(varM[1], prop(varM[1], inferred ? `${inferred} ${varM[1]}` : varM[1], inferred ? `Local ${inferred} variable.` : "Variable defined in your code.", inferred || "var"));
      }
    }
  }
  return { vars, defs: Array.from(defs.values()) };
}

function allTypeMethods(lang) {
  const byType = TYPE_METHODS[lang] || {};
  const merged = [];
  for (const list of Object.values(byType)) merged.push(...list);
  return merged;
}

function resolveCompletionContext(text, caret, lang) {
  const before = text.slice(0, caret);
  const { vars, defs } = inferCodeSymbols(before, lang);

  // Dot completion: receiver.memberPrefix (ignore numeric literals like 3.14)
  const dotM = before.match(/\.([A-Za-z_][A-Za-z0-9_]*|)$/);
  if (dotM) {
    const memberPrefix = dotM[1];
    const beforeDot = before.slice(0, before.length - dotM[0].length);
    if (!/\d$/.test(beforeDot)) {
      const statics = STATIC_MEMBERS[lang] || {};
      const byType = TYPE_METHODS[lang] || {};
      let pool = null;
      let expr = "";

      // Identifier receiver: math., l., Console.
      const idM = beforeDot.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
      if (idM) {
        const recv = idM[1];
        if (statics[recv]) pool = statics[recv];
        else if (vars[recv] && byType[vars[recv]]) pool = byType[vars[recv]];
        else {
          pool = allTypeMethods(lang);
          expr = recv;
        }
      } else {
        // Literal or call receiver: [1,2]., "abc"., {1:2}., s.split().
        const exprM = beforeDot.match(/(\[[^\]]*\]|\{[^}]*\}|["'][^"']*["']|[A-Za-z_][A-Za-z0-9_.]*\([^()]*\)|\([^()]*\))$/);
        const inferred = exprM ? inferExprType(exprM[1], lang, vars) : null;
        if (inferred && byType[inferred]) pool = byType[inferred];
        else if (exprM) {
          pool = [];
          expr = exprM[1];
        }
      }

      if (pool) {
        return { mode: "dot", prefix: memberPrefix, pool, allowEmpty: true, expr };
      }
    }
  }

  // Top-level completion: built-ins + user variables/functions + common modules (Python)
  const tokM = before.match(/(?:^|[^A-Za-z0-9_.])([A-Za-z_][A-Za-z0-9_]*)$/);
  const prefix = tokM ? tokM[1] : "";
  const globals = BUILTIN_HINTS[lang] || [];
  const seen = new Set(globals.map((g) => g.name.toLowerCase()));
  const pool = globals.concat(defs.filter((d) => !seen.has(d.name.toLowerCase())));
  if (lang === "python") {
    for (const mod of PYTHON_COMMON_MODULES) {
      const k = mod.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      pool.push(mod);
    }
  }
  return { mode: "global", prefix, pool, allowEmpty: false, expr: "" };
}

function filterCompletionItems(pool, prefix, allowEmpty) {
  const q = String(prefix || "").toLowerCase();
  const scored = [];
  for (const item of (pool || [])) {
    const name = String(item && item.name || "");
    if (!name) continue;
    const low = name.toLowerCase();
    if (!q) {
      if (!allowEmpty) continue;
      scored.push({ item, score: 50 });
      continue;
    }
    if (low === q) continue;
    let score = -1;
    if (low.startsWith(q)) score = 0;
    else if (low.includes(q)) score = 10 + Math.max(0, low.indexOf(q));
    else {
      let pi = 0;
      for (let i = 0; i < low.length && pi < q.length; i++) {
        if (low[i] === q[pi]) pi++;
      }
      if (pi === q.length) score = 30;
    }
    if (score >= 0) scored.push({ item, score });
  }
  scored.sort((a, b) => (a.score - b.score) || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, 120).map((x) => x.item);
}

function mergeSuggestItems(primary, secondary) {
  const out = [];
  const seen = new Set();
  for (const item of [...(primary || []), ...(secondary || [])]) {
    if (!item || !item.name) continue;
    const key = String(item.name).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.slice(0, 120);
}

const PYTHON_COMMON_MODULES = [
  "math","random","statistics","datetime","time","json","re","os","sys","pathlib","collections","itertools","functools",
  "typing","dataclasses","enum","copy","string","decimal","fractions","uuid","subprocess","threading","asyncio","logging",
  "sqlite3","csv","urllib","http","email","html","xml","unittest","argparse","pprint","bisect","heapq","array","base64",
  "hashlib","hmac","secrets","glob","shutil","tempfile","importlib","inspect","traceback","types","warnings","platform",
  "numpy","pandas","matplotlib","matplotlib.pyplot","seaborn","scipy","sklearn","requests","flask","django","fastapi",
  "sympy","networkx","PIL","cv2","torch","tensorflow"
].map((name) => prop(name, name, `Python module ${name}.`, "module"));

function ensureSuggestMirror() {
  if (suggestMirror) return suggestMirror;
  const div = document.createElement("div");
  div.setAttribute("aria-hidden", "true");
  Object.assign(div.style, {
    position: "fixed",
    left: "-9999px",
    top: "-9999px",
    visibility: "hidden",
    pointerEvents: "none",
    whiteSpace: "pre",
    overflow: "hidden",
  });
  document.body.appendChild(div);
  suggestMirror = div;
  return div;
}

let activeSuggestInput = practiceCode;

function getCodeContextBeforeCaret(target, caret) {
  const localBefore = target.value.slice(0, caret);
  if (target === practiceCode) return localBefore;
  const card = target.closest(".nb-cell");
  const cellId = card ? card.dataset.cellId : null;
  const idx = cellId ? nbCells.findIndex((c) => c.id === cellId) : -1;
  if (idx <= 0) return localBefore;
  const prior = nbCells.slice(0, idx).map((c) => c.code).join("\n");
  return prior + "\n" + localBefore;
}

function positionSuggest(caret, target = activeSuggestInput || practiceCode) {
  const surface = target.parentElement;
  if (!surface || !practiceSuggest) return;
  if (practiceSuggest.parentElement !== surface) {
    surface.appendChild(practiceSuggest);
  }
  const cs = getComputedStyle(target);
  const mirror = ensureSuggestMirror();
  const props = [
    "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "boxSizing", "tabSize",
  ];
  for (const prop of props) mirror.style[prop] = cs[prop];
  mirror.style.width = target.clientWidth + "px";
  mirror.textContent = target.value.slice(0, caret);
  const marker = document.createElement("span");
  marker.textContent = "|";
  mirror.appendChild(marker);

  const lineH = parseFloat(cs.lineHeight) || 22;
  const rawLeft = marker.offsetLeft - target.scrollLeft;
  const rawTop = marker.offsetTop - target.scrollTop + lineH + 4;
  const maxLeft = Math.max(8, surface.clientWidth - practiceSuggest.offsetWidth - 8);
  const left = Math.max(8, Math.min(rawLeft, maxLeft));
  const popupH = practiceSuggest.offsetHeight || 180;
  const top = target === practiceCode && rawTop + popupH > surface.clientHeight - 8
    ? Math.max(8, marker.offsetTop - target.scrollTop - popupH - 4)
    : Math.max(8, rawTop);

  practiceSuggest.style.left = left + "px";
  practiceSuggest.style.top = top + "px";
}

function hideSuggest() {
  suggestItems = [];
  suggestIndex = 0;
  suggestPrefixLen = 0;
  if (practiceSuggest) {
    practiceSuggest.classList.add("hidden");
    practiceSuggest.innerHTML = "";
  }
}

function renderSuggest(items, prefixLen, target = activeSuggestInput || practiceCode) {
  if (!practiceSuggest || !items.length) {
    hideSuggest();
    return;
  }
  activeSuggestInput = target;
  if (practiceSuggest.parentElement !== target.parentElement && target.parentElement) {
    target.parentElement.appendChild(practiceSuggest);
  }
  suggestItems = items;
  suggestPrefixLen = prefixLen;
  if (suggestIndex >= items.length) suggestIndex = 0;

  practiceSuggest.innerHTML = "";
  items.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "suggest-item" + (idx === suggestIndex ? " is-selected" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", idx === suggestIndex ? "true" : "false");

    const top = document.createElement("div");
    top.className = "suggest-top";
    const sig = document.createElement("span");
    sig.className = "suggest-sig";
    sig.textContent = item.sig;
    const tag = document.createElement("span");
    tag.className = "suggest-tag";
    tag.textContent = item.tag;
    top.append(sig, tag);

    const doc = document.createElement("div");
    doc.className = "suggest-doc";
    doc.textContent = item.doc;

    btn.append(top, doc);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      acceptSuggest(idx);
    });
    practiceSuggest.appendChild(btn);
  });

  const foot = document.createElement("div");
  foot.className = "practice-suggest-foot";
  practiceSuggest.appendChild(foot);
  updateSuggestFooter();

  practiceSuggest.classList.remove("hidden");
  positionSuggest(target.selectionStart, target);
}

function updateSuggestFooter() {
  const foot = practiceSuggest && practiceSuggest.querySelector(".practice-suggest-foot");
  if (!foot) return;
  const hasGhost = Boolean(ghostText && ghostInput === activeSuggestInput);
  foot.textContent = hasGhost
    ? "Tab to insert • Enter for AI completion • ↑↓ navigate • Esc close"
    : "Tab to insert • ↑↓ to navigate • Esc to close";
}

function refreshSuggestSelection() {
  if (!practiceSuggest) return;
  const rows = practiceSuggest.querySelectorAll(".suggest-item");
  rows.forEach((row, idx) => {
    const active = idx === suggestIndex;
    row.classList.toggle("is-selected", active);
    row.setAttribute("aria-selected", active ? "true" : "false");
    if (active) row.scrollIntoView({ block: "nearest" });
  });
}

function acceptSuggest(idx = suggestIndex) {
  const item = suggestItems[idx];
  const target = activeSuggestInput || practiceCode;
  if (!item || !target) return;
  clearGhost();
  const caret = target.selectionStart;
  const start = caret - suggestPrefixLen;
  const val = target.value;
  target.value = val.slice(0, start) + item.insert + val.slice(target.selectionEnd);
  const nextCaret = start + item.insert.length - (item.cursorBack || 0);
  target.focus();
  target.setSelectionRange(nextCaret, nextCaret);
  if (target === practiceCode) {
    practiceDrafts[practiceLang] = target.value;
  } else {
    const card = target.closest(".nb-cell");
    const cell = card && nbCells.find((c) => c.id === card.dataset.cellId);
    if (cell) {
      cell.code = target.value;
      saveNbDraft();
    }
    autoResizeCell(target);
  }
  hideSuggest();
}

function requestPythonCompletions(ctx, target, allowEmpty) {
  if (!target || practiceLang !== "python" || !practiceHintsEnabled) return;
  if (!ctx || !pythonRuntimeInitialized) return;
  const dynamicEligible = ctx.mode === "dot" ? Boolean(ctx.expr || allowEmpty || String(ctx.prefix || "").length >= 0) : (allowEmpty || String(ctx.prefix || "").length >= 1);
  if (!dynamicEligible) return;
  const key = `${ctx.mode}|${ctx.expr || ""}|${ctx.prefix || ""}|${target === practiceCode ? "code" : "nb"}`;
  if (key === suggestDynamicKey && suggestDynamicItems.length) return;
  suggestDynamicKey = key;
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => {
    try {
      const worker = ensurePracticeWorker();
      suggestRequestId += 1;
      const reqId = "suggest-" + suggestRequestId;
      worker.postMessage({
        id: reqId,
        type: "complete",
        expr: ctx.expr || "",
        prefix: ctx.prefix || "",
      });
      worker.__codementorSuggestTarget = target;
      worker.__codementorSuggestReq = reqId;
      worker.__codementorSuggestKey = key;
      worker.__codementorSuggestPrefixLen = String(ctx.prefix || "").length;
    } catch (_) {}
  }, 80);
}

function updateSuggest(allowEmpty = false, target = activeSuggestInput || practiceCode) {
  if (!target || !practiceHintsEnabled || target.readOnly || target.selectionStart !== target.selectionEnd) {
    hideSuggest();
    return;
  }
  activeSuggestInput = target;
  const fullBefore = getCodeContextBeforeCaret(target, target.selectionStart);
  const ctx = resolveCompletionContext(fullBefore, fullBefore.length, practiceLang);
  const staticItems = filterCompletionItems(ctx.pool, ctx.prefix, allowEmpty || ctx.allowEmpty);
  const key = `${ctx.mode}|${ctx.expr || ""}|${ctx.prefix || ""}|${target === practiceCode ? "code" : "nb"}`;
  const dynamicItems = (practiceLang === "python" && suggestDynamicKey === key) ? suggestDynamicItems : [];
  const items = mergeSuggestItems(staticItems, dynamicItems);
  if (!items.length) {
    if (practiceLang === "python") requestPythonCompletions(ctx, target, allowEmpty || ctx.allowEmpty);
    hideSuggest();
    return;
  }
  suggestIndex = 0;
  renderSuggest(items, ctx.prefix.length, target);
  if (practiceLang === "python") requestPythonCompletions(ctx, target, allowEmpty || ctx.allowEmpty);
}

function handleSuggestKeydown(e, target) {
  if (e.ctrlKey && e.code === "Space") {
    e.preventDefault();
    if (!practiceHintsEnabled) {
      practiceHintsEnabled = true;
      try { localStorage.setItem(PRACTICE_HINTS_KEY, "1"); } catch (_) {}
      syncHintsToggle();
    }
    updateSuggest(true, target);
    return true;
  }
  if (!suggestItems.length || activeSuggestInput !== target) return false;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    suggestIndex = (suggestIndex + 1) % suggestItems.length;
    refreshSuggestSelection();
    return true;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length;
    refreshSuggestSelection();
    return true;
  }
  if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    acceptSuggest(suggestIndex);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    hideSuggest();
    return true;
  }
  return false;
}

// ── Copilot Ghost-Text AI Completion ──────────────────────────────────────
const GHOST_DEBOUNCE_MS = 380;
let ghostTimer = null;
let ghostController = null;
let ghostText = "";
let ghostCaret = 0;
let ghostInput = null;
let ghostSnapshot = "";
const ghostCache = new Map();
const GHOST_CACHE_LIMIT = 40;

function ghostCacheGet(key) {
  if (!ghostCache.has(key)) return null;
  const val = ghostCache.get(key);
  ghostCache.delete(key);
  ghostCache.set(key, val);
  return val;
}

function ghostCacheSet(key, val) {
  if (ghostCache.has(key)) ghostCache.delete(key);
  ghostCache.set(key, val);
  if (ghostCache.size > GHOST_CACHE_LIMIT) {
    const oldest = ghostCache.keys().next().value;
    ghostCache.delete(oldest);
  }
}

function syncGhostScroll(target) {
  if (!practiceGhostInner || !target) return;
  practiceGhostInner.style.transform = `translate3d(${-target.scrollLeft}px, ${-target.scrollTop}px, 0)`;
}

function clearGhost() {
  clearTimeout(ghostTimer);
  ghostTimer = null;
  if (ghostController) {
    try { ghostController.abort(); } catch (_) {}
    ghostController = null;
  }
  const prevTarget = ghostInput;
  ghostText = "";
  ghostCaret = 0;
  ghostInput = null;
  ghostSnapshot = "";
  if (practiceGhost) practiceGhost.classList.add("hidden");
  if (practiceGhostPrefix) practiceGhostPrefix.textContent = "";
  if (practiceGhostSuffix) practiceGhostSuffix.textContent = "";
  if (prevTarget && prevTarget !== practiceCode) {
    autoResizeCell(prevTarget);
  }
  updateSuggestFooter();
}

function canShowGhostAt(target, caret) {
  if (!target || !practiceHintsEnabled || target.readOnly) return false;
  if (target.selectionStart !== target.selectionEnd || target.selectionStart !== caret) return false;
  const restOfLine = target.value.slice(caret).split("\n")[0];
  return restOfLine.trim() === "";
}

function renderGhost(target, caret, completion) {
  if (!practiceGhost || !practiceGhostPrefix || !practiceGhostSuffix) return;
  if (!completion || !canShowGhostAt(target, caret)) {
    clearGhost();
    return;
  }
  const host = target.parentElement;
  if (host && practiceGhost.parentElement !== host) {
    host.appendChild(practiceGhost);
  }
  ghostInput = target;
  ghostCaret = caret;
  ghostText = completion;
  ghostSnapshot = target.value;

  practiceGhostPrefix.textContent = target.value.slice(0, caret);
  practiceGhostSuffix.textContent = completion;
  practiceGhost.classList.remove("hidden");
  syncGhostScroll(target);
  updateSuggestFooter();

  if (target !== practiceCode) {
    const cs = getComputedStyle(target);
    const padV = (parseFloat(cs.paddingTop) || 12) + (parseFloat(cs.paddingBottom) || 12);
    const ghostH = (practiceGhostInner ? practiceGhostInner.offsetHeight : 0) + padV;
    autoResizeCell(target, Math.ceil(ghostH));
  }
}

function acceptGhost(target) {
  if (!ghostText || ghostInput !== target) return false;
  const completion = ghostText;
  const caret = target.selectionStart;
  const val = target.value;
  target.value = val.slice(0, caret) + completion + val.slice(target.selectionEnd);
  const nextCaret = caret + completion.length;
  target.focus();
  target.setSelectionRange(nextCaret, nextCaret);

  if (target === practiceCode) {
    practiceDrafts[practiceLang] = target.value;
  } else {
    const card = target.closest(".nb-cell");
    const cell = card && nbCells.find((c) => c.id === card.dataset.cellId);
    if (cell) {
      cell.code = target.value;
      saveNbDraft();
    }
    autoResizeCell(target);
  }
  clearGhost();
  hideSuggest();
  return true;
}

function checkGhostCaret(target) {
  if (!ghostText || ghostInput !== target) return;
  if (target.selectionStart !== target.selectionEnd || target.selectionStart !== ghostCaret) {
    clearGhost();
  }
}

function trimGhostOverlap(prefix, completion) {
  let out = String(completion || "").replace(/\r\n/g, "\n");
  if (!out || !prefix) return out;
  const lastLine = String(prefix).split("\n").pop() || "";
  if (!lastLine) return out;

  if (out.startsWith(lastLine)) return out.slice(lastLine.length);

  const trimmedLine = lastLine.trimStart();
  if (trimmedLine && out.trimStart().startsWith(trimmedLine)) {
    const lead = out.length - out.trimStart().length;
    out = out.slice(lead + trimmedLine.length);
    if (lastLine.endsWith(" ") && out.startsWith(" ")) out = out.slice(1);
    return out;
  }

  const tokM = lastLine.match(/([A-Za-z_][A-Za-z0-9_.]*)$/);
  if (tokM) {
    const tok = tokM[1];
    if (out.startsWith(tok)) return out.slice(tok.length);
    if (tok.includes(".")) {
      const tail = tok.split(".").pop();
      if (tail && out.startsWith(tail)) return out.slice(tail.length);
    }
  }

  if (lastLine.endsWith(" ") && out.startsWith(" ")) return out.slice(1);
  return out;
}

function scheduleGhost(target) {
  clearGhost();
  if (!target || !practiceHintsEnabled || target.readOnly) return;
  if (target.selectionStart !== target.selectionEnd) return;

  const caret = target.selectionStart;
  const snapshot = target.value;
  if (!canShowGhostAt(target, caret)) return;

  const fullPrefix = getCodeContextBeforeCaret(target, caret);
  if (fullPrefix.trim().length < 2) return;

  const suffix = snapshot.slice(caret, caret + 1200);
  const cellCode = target === practiceCode ? "" : snapshot;
  const lang = practiceLang;
  const mode = ghostMode;
  const model = ghostModel;
  const instructions = ghostInstructions;
  const cacheKey = `${lang}|${mode}|${model}|${instructions}|${fullPrefix.slice(-600)}|${suffix.slice(0, 200)}`;
  const cached = ghostCacheGet(cacheKey);
  if (cached !== null) {
    if (cached) renderGhost(target, caret, cached);
    return;
  }

  ghostTimer = setTimeout(async () => {
    if (document.activeElement !== target) return;
    if (target.value !== snapshot || target.selectionStart !== caret) return;

    const controller = new AbortController();
    ghostController = controller;
    const headers = { "Content-Type": "application/json" };
    if (appSession) headers.Authorization = "Bearer " + appSession;

    try {
      const res = await fetch(BACKEND_URL + "/api/complete", {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          language: lang,
          prefix: fullPrefix,
          suffix,
          cell_code: cellCode,
          mode,
          instructions,
          model,
        }),
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const rawText = typeof data.completion === "string" ? data.completion.replace(/\r\n/g, "\n") : "";
      const text = trimGhostOverlap(fullPrefix, rawText);
      ghostCacheSet(cacheKey, text.trim() ? text : "");
      if (!text.trim()) return;
      if (ghostController !== controller) return;
      if (document.activeElement !== target || target.value !== snapshot || target.selectionStart !== caret) return;
      if (practiceLang !== lang || !practiceHintsEnabled) return;
      renderGhost(target, caret, text);
    } catch (_) {
      // Aborted or offline: silently stay out of the way
    } finally {
      if (ghostController === controller) ghostController = null;
    }
  }, GHOST_DEBOUNCE_MS);
}

function handleGhostKeydown(e, target) {
  if (!ghostText || ghostInput !== target) return false;
  if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    acceptGhost(target);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    clearGhost();
    return true;
  }
  return false;
}

practiceCode.addEventListener("focus", () => {
  activeSuggestInput = practiceCode;
});
practiceCode.addEventListener("input", () => {
  practiceDrafts[practiceLang] = practiceCode.value;
  updateSuggest(false, practiceCode);
  scheduleGhost(practiceCode);
});
practiceCode.addEventListener("scroll", () => {
  if (suggestItems.length && activeSuggestInput === practiceCode) {
    positionSuggest(practiceCode.selectionStart, practiceCode);
  }
  if (ghostInput === practiceCode && ghostText) syncGhostScroll(practiceCode);
});
practiceCode.addEventListener("mouseup", () => checkGhostCaret(practiceCode));
practiceCode.addEventListener("blur", () => {
  setTimeout(() => {
    if (activeSuggestInput === practiceCode) hideSuggest();
    if (ghostInput === practiceCode) clearGhost();
  }, 120);
});
practiceCode.addEventListener("paste", (e) => {
  e.preventDefault();
  setPracticeState("Paste is off — type your code");
});
practiceCode.addEventListener("drop", (e) => {
  e.preventDefault();
  setPracticeState("Paste is off — type your code");
});
practiceCode.addEventListener("dragover", (e) => e.preventDefault());
practiceCode.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    hideSuggest();
    clearGhost();
    runPractice();
    return;
  }
  if (handleSuggestKeydown(e, practiceCode)) return;
  handleGhostKeydown(e, practiceCode);
});
practiceCode.addEventListener("keyup", (e) => {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
    checkGhostCaret(practiceCode);
  }
});
pythonModeBtns.forEach((btn) => {
  btn.onclick = () => setPythonMode(btn.dataset.pyMode);
});
if (nbAddCellBtn) nbAddCellBtn.onclick = () => addNotebookCell(null, "", true);
if (nbRunAllBtn) nbRunAllBtn.onclick = runAllNotebookCells;
if (nbRestartBtn) nbRestartBtn.onclick = () => restartNotebookKernel(false);
if (nbClearOutputsBtn) nbClearOutputsBtn.onclick = clearNotebookOutputs;
if (nbStopBtn) nbStopBtn.onclick = () => stopPractice(true);
let ghostModel = (() => {
  try {
    const v = localStorage.getItem(GHOST_MODEL_KEY) || "default";
    return GHOST_MODELS.has(v) ? v : "default";
  } catch (_) {
    return "default";
  }
})();
let ghostMode = (() => {
  try {
    const v = localStorage.getItem(GHOST_MODE_KEY);
    return v === "coach" || v === "builtins" ? v : "copilot";
  } catch (_) {
    return "copilot";
  }
})();
let ghostInstructions = (() => {
  try { return localStorage.getItem(GHOST_RULES_KEY) || ""; } catch (_) { return ""; }
})();

function syncGhostRulesUi() {
  if (ghostModelSelect) ghostModelSelect.value = ghostModel;
  if (ghostModeSelect) ghostModeSelect.value = ghostMode;
  if (ghostInstructionsInput) ghostInstructionsInput.value = ghostInstructions;
  if (ghostRulesHint) {
    const needsGroqKey = ghostModel !== "default" && authConfig && authConfig.groq_configured === false;
    ghostRulesHint.textContent = needsGroqKey
      ? "Requires GROQ_API_KEY on backend"
      : "Applies to next inline completion";
  }
  if (practiceRulesBtn) {
    const customized = ghostModel !== "default" || ghostMode !== "copilot" || Boolean(ghostInstructions.trim());
    practiceRulesBtn.textContent = customized ? "AI rules •" : "AI rules";
  }
}

function setGhostRulesOpen(open) {
  if (!practiceRulesPanel || !practiceRulesBtn) return;
  practiceRulesPanel.classList.toggle("hidden", !open);
  practiceRulesBtn.setAttribute("aria-expanded", open ? "true" : "false");
}

if (practiceRulesBtn && practiceRulesPanel) {
  practiceRulesBtn.onclick = (e) => {
    e.stopPropagation();
    setGhostRulesOpen(practiceRulesPanel.classList.contains("hidden"));
  };
  document.addEventListener("click", (e) => {
    if (
      !practiceRulesPanel.classList.contains("hidden") &&
      !practiceRulesPanel.contains(e.target) &&
      e.target !== practiceRulesBtn
    ) {
      setGhostRulesOpen(false);
    }
  });
}
if (ghostModelSelect) {
  ghostModelSelect.onchange = () => {
    const picked = ghostModelSelect.value || "default";
    ghostModel = GHOST_MODELS.has(picked) ? picked : "default";
    try { localStorage.setItem(GHOST_MODEL_KEY, ghostModel); } catch (_) {}
    ghostCache.clear();
    clearGhost();
    syncGhostRulesUi();
  };
}
if (ghostModeSelect) {
  ghostModeSelect.onchange = () => {
    ghostMode = ghostModeSelect.value || "copilot";
    try { localStorage.setItem(GHOST_MODE_KEY, ghostMode); } catch (_) {}
    ghostCache.clear();
    clearGhost();
    syncGhostRulesUi();
  };
}
if (ghostInstructionsInput) {
  ghostInstructionsInput.addEventListener("input", () => {
    ghostInstructions = ghostInstructionsInput.value.slice(0, 350);
    try { localStorage.setItem(GHOST_RULES_KEY, ghostInstructions); } catch (_) {}
    ghostCache.clear();
    clearGhost();
    syncGhostRulesUi();
  });
}
if (ghostRulesReset) {
  ghostRulesReset.onclick = () => {
    ghostModel = "default";
    ghostMode = "copilot";
    ghostInstructions = "";
    try {
      localStorage.removeItem(GHOST_MODEL_KEY);
      localStorage.removeItem(GHOST_MODE_KEY);
      localStorage.removeItem(GHOST_RULES_KEY);
    } catch (_) {}
    ghostCache.clear();
    clearGhost();
    syncGhostRulesUi();
  };
}

if (practiceHintsToggle) {
  practiceHintsToggle.onclick = () => {
    practiceHintsEnabled = !practiceHintsEnabled;
    try { localStorage.setItem(PRACTICE_HINTS_KEY, practiceHintsEnabled ? "1" : "0"); } catch (_) {}
    syncHintsToggle();
    (activeSuggestInput || practiceCode).focus();
  };
}
practiceDialog.addEventListener("cancel", (e) => {
  if (suggestItems.length || ghostText) {
    e.preventDefault();
    hideSuggest();
    clearGhost();
  }
});
practiceDialog.addEventListener("close", () => {
  hideSuggest();
  clearGhost();
  setGhostRulesOpen(false);
  stopPractice(practiceBusy);
});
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

applyPracticeLangChrome(practiceLang);
syncHintsToggle();
syncGhostRulesUi();
restore();
handleAuthReturn();
initAuth();
if (!handleGhReturn()) refreshGhUser();
autoResize();
