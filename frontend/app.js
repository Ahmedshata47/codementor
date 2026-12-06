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
const practiceOutput = document.getElementById("practiceOutput");
const practiceState = document.getElementById("practiceState");
const practiceRun = document.getElementById("practiceRun");
const practiceReset = document.getElementById("practiceReset");
const practiceStop = document.getElementById("practiceStop");
const practiceIntro = document.getElementById("practiceIntro");
const practiceNote = document.getElementById("practiceNote");
const practiceOutputLabel = document.getElementById("practiceOutputLabel");
const practicePreview = document.getElementById("practicePreview");
const practiceSandbox = document.getElementById("practiceSandbox");
const practiceLangs = Array.from(document.querySelectorAll(".practice-lang"));
const practiceGitHub = document.getElementById("practiceGitHub");
const practicePush = document.getElementById("practicePush");
const practiceHintsToggle = document.getElementById("practiceHintsToggle");
const practiceSuggest = document.getElementById("practiceSuggest");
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
  practiceOutput.textContent = text;
  practiceOutput.classList.remove("has-error");
  practiceOutput.scrollTop = 0;
}

function writePracticeOutput(text, kind) {
  practiceOutput.textContent += text;
  if (kind === "error") practiceOutput.classList.add("has-error");
  practiceOutput.scrollTop = practiceOutput.scrollHeight;
}

function setPracticeState(text, tone) {
  practiceState.textContent = text;
  practiceState.classList.toggle("is-busy", tone === "busy");
  practiceState.classList.toggle("is-error", tone === "error");
}

function setPracticeBusy(on) {
  practiceBusy = on;
  practiceRun.disabled = on;
  practiceStop.classList.toggle("hidden", !on);
  practiceCode.readOnly = on;
}



function csharpUsesStdin(code) {
  return /\bConsole\s*\.\s*(ReadLine|ReadKey|Read)\s*\(/.test(String(code));
}

function codeUsesStdin(lang, code) {
  if (lang === "python") return /\binput\s*\(/.test(String(code));
  if (lang === "csharp") return csharpUsesStdin(code);
  return false;
}

function makePromptStdin(lang, code) {
  let count = 0;
  const limit = lang === "csharp" ? 200 : 5000;
  return {
    isatty: false,
    read(buf) {
      if (count >= limit) return 0;
      const promptText = (lang === "csharp" && /\bReadKey\s*\(/.test(String(code)))
        ? "Console.ReadKey (Cancel to end input)"
        : (lang === "csharp" ? "Console.ReadLine (Cancel to end input)" : "Python input (Cancel to end input)");
      const value = window.prompt(promptText);
      const atEof = value === null;
      const line = atEof ? "" : String(value);
      const bytes = new TextEncoder().encode(atEof ? "" : (line + "\n"));
      if (bytes.length) buf.set(bytes.subarray(0, buf.length));
      if (!atEof) writePracticeOutput(line + "\n", "out");
      count += 1;
      return Math.min(bytes.length, buf.length);
    },
  };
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
  if (!msg || msg.id !== practiceRunId) return;

  if (msg.type === "status") {
    setPracticeState(msg.message, "busy");
  } else if (msg.type === "running") {
    setPracticeState("Running…", "busy");
  } else if (msg.type === "stdout") {
    writePracticeOutput(msg.text, "out");
  } else if (msg.type === "stderr") {
    writePracticeOutput(msg.text, "error");
  } else if (msg.type === "prompt") {
    answerPracticePrompt(msg.text);
  } else if (msg.type === "done") {
    if (!practiceOutput.textContent) writePracticeOutput("(no output)\n", "out");
    setPracticeState("Done", "ok");
    setPracticeBusy(false);
    practiceCode.focus();
  } else if (msg.type === "exited") {
    setPracticeState("Exited");
    setPracticeBusy(false);
    practiceCode.focus();
  } else if (msg.type === "error") {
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
}

function setPracticeLang(lang) {
  if (lang === practiceLang || !PRACTICE_STARTERS[lang]) return;
  practiceDrafts[practiceLang] = practiceCode.value;
  stopPractice(false);
  hideSuggest();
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
  setPracticeBusy(false);
  if (showMessage && wasBusy) {
    showPracticeOutput(true);
    writePracticeOutput("[stopped]\n", "error");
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

function ghSavePendingPractice() {
  try {
    localStorage.setItem(
      GH_PENDING_KEY,
      JSON.stringify({ lang: practiceLang, code: practiceCode.value })
    );
  } catch (_) {}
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
  practiceDrafts[pending.lang] = pending.code || PRACTICE_STARTERS[pending.lang];
  applyPracticeLangChrome(practiceLang);
  practiceCode.value = practiceDrafts[pending.lang];

  showPracticeOutput(practiceLang !== "flutter");
  clearPracticeOutput(practicePromptFor(practiceLang));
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
  return folder + "/" + (fileName || (lang === "python" ? "main.py" : "main.dart"));
}

function ghDefaultFileName(lang) {
  let last = "";
  try {
    last = localStorage.getItem(GH_FILE_KEY + lang) || "";
  } catch (_) {}
  if (last) return last;
  return lang === "python" ? "main.py" : "main.dart";
}

function ghCleanFileName(raw, lang) {
  const ext = lang === "python" ? ".py" : ".dart";
  let name = String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^A-Za-z0-9._/-]/g, "-");
  if (!name) return ghDefaultFileName(lang);
  if (!name.toLowerCase().endsWith(ext)) name += ext;
  return name;
}

async function pushGh() {
  if (!ghSession) {
    connectGh();
    return;
  }
  if (practiceBusy) return;
  const code = practiceCode.value;
  if (!code.trim()) {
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
    localStorage.setItem(GH_FILE_KEY + lang, fileName);
  } catch (_) {}

  let isPrivate = true;
  let repoExists = false;
  try {
    const checkRes = await fetch(BACKEND_URL + "/github/repo?name=" + encodeURIComponent(repo), {
      headers: { Authorization: "Bearer " + ghSession },
    });
    const checkData = await checkRes.json().catch(() => ({}));
    if (checkRes.status === 401) {
      ghClearSession();
      showPracticeOutput(true);
      writePracticeOutput("GitHub session expired. Connect again.\n", "error");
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
    "Practice " + practiceLangLabel(lang) + " - " + fileName + " - " + new Date().toISOString().slice(0, 10);
  setPracticeState("Pushing...", "busy");

  try {
    const res = await fetch(BACKEND_URL + "/github/push", {
      method: "POST",
      headers: ghHeaders(),
      body: JSON.stringify({
        repo,
        private: isPrivate,
        path: practiceGhPath(lang, fileName),
        content: code,
        message,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      ghClearSession();
      showPracticeOutput(true);
      writePracticeOutput("GitHub session expired. Connect again.\n", "error");
      setPracticeState("Error", "error");
      return;
    }
    if (!res.ok) throw new Error(data.detail || "Push failed.");
    showPracticeOutput(true);
    writePracticeOutput("Pushed to " + data.html_url + "\n", "out");
    setPracticeState("Pushed", "ok");
  } catch (err) {
    showPracticeOutput(true);
    writePracticeOutput(String(err && err.message ? err.message : err) + "\n", "error");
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
    showPracticeOutput(true);
    clearPracticeOutput("");
    writePracticeOutput(error + "\n", "error");
    setPracticeState("GitHub error", "error");
  } else {
    clearPracticeOutput("Connected to GitHub. Use Push to save this file to a new repository.\n");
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
  showPracticeOutput(practiceLang !== "flutter");
  practiceCode.focus();
}

function resetPractice() {
  stopPractice(false);
  practiceDrafts[practiceLang] = PRACTICE_STARTERS[practiceLang];
  practiceCode.value = PRACTICE_STARTERS[practiceLang];

  showPracticeOutput(practiceLang !== "flutter");
  clearPracticeOutput(practicePromptFor(practiceLang));
  setPracticeState("Ready");
  setPracticeBusy(false);
  practiceCode.focus();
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

  const code = practiceCode.value;
  if (!code.trim()) {
    clearPracticeOutput("(nothing to run)\n");
    setPracticeState("Empty", "error");
    return;
  }
let args = [];
  if (practiceUsesArgv(code)) {
    const raw = window.prompt(
      "Command-line arguments (space-separated)",
      practiceArgs
    );
    if (raw !== null) practiceArgs = raw;
    args = raw === null ? [] : parsePracticeArgs(raw);
  }

  practiceRunId += 1;
  const id = practiceRunId;
  clearPracticeOutput("");
  setPracticeState("Starting Python…", "busy");
  setPracticeBusy(true);

  try {
    const payload = { id, code, input: "", args, promptStdin: !practiceStdinSAB && codeUsesStdin("python", code) };
    if (practiceStdinSAB) payload.stdinSAB = practiceStdinSAB;
    ensurePracticeWorker().postMessage(payload);
  } catch (err) {
    writePracticeOutput("Could not start Python: " + (err.message || err) + "\n", "error");
    setPracticeState("Error", "error");
    setPracticeBusy(false);
  }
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
// ── Built-in function autocomplete for Code Practice ────────────────────────
const BUILTIN_HINTS = {
  python: [
    { name: "print", sig: "print(*values, sep=' ', end='\\n')", doc: "Write values to standard output.", insert: "print()", cursorBack: 1, tag: "built-in" },
    { name: "input", sig: "input(prompt='')", doc: "Read a line of text from the user.", insert: "input()", cursorBack: 1, tag: "built-in" },
    { name: "len", sig: "len(obj)", doc: "Return the number of items in a sequence or collection.", insert: "len()", cursorBack: 1, tag: "built-in" },
    { name: "range", sig: "range(start, stop, step=1)", doc: "Generate an immutable sequence of integers.", insert: "range()", cursorBack: 1, tag: "built-in" },
    { name: "enumerate", sig: "enumerate(iterable, start=0)", doc: "Yield (index, item) pairs while iterating.", insert: "enumerate()", cursorBack: 1, tag: "built-in" },
    { name: "zip", sig: "zip(*iterables)", doc: "Pair elements across multiple iterables in parallel.", insert: "zip()", cursorBack: 1, tag: "built-in" },
    { name: "sorted", sig: "sorted(iterable, key=None, reverse=False)", doc: "Return a new sorted list from any iterable.", insert: "sorted()", cursorBack: 1, tag: "built-in" },
    { name: "reversed", sig: "reversed(seq)", doc: "Return a reverse iterator over a sequence.", insert: "reversed()", cursorBack: 1, tag: "built-in" },
    { name: "sum", sig: "sum(iterable, start=0)", doc: "Return the sum of numeric items.", insert: "sum()", cursorBack: 1, tag: "built-in" },
    { name: "min", sig: "min(iterable, key=None)", doc: "Return the smallest item in an iterable.", insert: "min()", cursorBack: 1, tag: "built-in" },
    { name: "max", sig: "max(iterable, key=None)", doc: "Return the largest item in an iterable.", insert: "max()", cursorBack: 1, tag: "built-in" },
    { name: "abs", sig: "abs(x)", doc: "Return the absolute value of a number.", insert: "abs()", cursorBack: 1, tag: "built-in" },
    { name: "round", sig: "round(number, ndigits=None)", doc: "Round a number to a given precision.", insert: "round()", cursorBack: 1, tag: "built-in" },
    { name: "all", sig: "all(iterable)", doc: "Return True if every element in the iterable is truthy.", insert: "all()", cursorBack: 1, tag: "built-in" },
    { name: "any", sig: "any(iterable)", doc: "Return True if at least one element is truthy.", insert: "any()", cursorBack: 1, tag: "built-in" },
    { name: "map", sig: "map(func, iterable)", doc: "Apply a function lazily to every item.", insert: "map()", cursorBack: 1, tag: "built-in" },
    { name: "filter", sig: "filter(func, iterable)", doc: "Keep items for which func returns True.", insert: "filter()", cursorBack: 1, tag: "built-in" },
    { name: "list", sig: "list(iterable=())", doc: "Create a mutable list.", insert: "list()", cursorBack: 1, tag: "type" },
    { name: "dict", sig: "dict(**kwargs)", doc: "Create a key-value dictionary.", insert: "dict()", cursorBack: 1, tag: "type" },
    { name: "set", sig: "set(iterable=())", doc: "Create a collection of unique hashable items.", insert: "set()", cursorBack: 1, tag: "type" },
    { name: "tuple", sig: "tuple(iterable=())", doc: "Create an immutable tuple.", insert: "tuple()", cursorBack: 1, tag: "type" },
    { name: "int", sig: "int(x, base=10)", doc: "Convert a value or string to an integer.", insert: "int()", cursorBack: 1, tag: "type" },
    { name: "float", sig: "float(x)", doc: "Convert a value or string to a floating-point number.", insert: "float()", cursorBack: 1, tag: "type" },
    { name: "str", sig: "str(object='')", doc: "Convert an object to its string representation.", insert: "str()", cursorBack: 1, tag: "type" },
    { name: "bool", sig: "bool(x)", doc: "Convert a value to True or False.", insert: "bool()", cursorBack: 1, tag: "type" },
    { name: "isinstance", sig: "isinstance(obj, class_or_tuple)", doc: "Check if an object is an instance of a type.", insert: "isinstance()", cursorBack: 1, tag: "built-in" },
    { name: "append", sig: "list.append(item)", doc: "Add an item to the end of a list in place.", insert: "append()", cursorBack: 1, tag: "method" },
    { name: "extend", sig: "list.extend(iterable)", doc: "Append all items from an iterable to a list.", insert: "extend()", cursorBack: 1, tag: "method" },
    { name: "pop", sig: "seq.pop(index=-1)", doc: "Remove and return an item by index or key.", insert: "pop()", cursorBack: 1, tag: "method" },
    { name: "get", sig: "dict.get(key, default=None)", doc: "Safely look up a key without raising KeyError.", insert: "get()", cursorBack: 1, tag: "method" },
    { name: "items", sig: "dict.items()", doc: "Return a view of (key, value) pairs.", insert: "items()", cursorBack: 0, tag: "method" },
    { name: "keys", sig: "dict.keys()", doc: "Return a view of dictionary keys.", insert: "keys()", cursorBack: 0, tag: "method" },
    { name: "values", sig: "dict.values()", doc: "Return a view of dictionary values.", insert: "values()", cursorBack: 0, tag: "method" },
    { name: "split", sig: "str.split(sep=None, maxsplit=-1)", doc: "Split a string into a list of substrings.", insert: "split()", cursorBack: 1, tag: "method" },
    { name: "join", sig: "sep.join(iterable)", doc: "Concatenate strings using sep as the delimiter.", insert: "join()", cursorBack: 1, tag: "method" },
    { name: "strip", sig: "str.strip(chars=None)", doc: "Remove leading and trailing whitespace or chars.", insert: "strip()", cursorBack: 0, tag: "method" },
    { name: "replace", sig: "str.replace(old, new, count=-1)", doc: "Return a copy with occurrences replaced.", insert: "replace()", cursorBack: 1, tag: "method" },
    { name: "math.isqrt", sig: "math.isqrt(n)", doc: "Exact integer floor square root of a non-negative int.", insert: "math.isqrt()", cursorBack: 1, tag: "math" },
    { name: "math.sqrt", sig: "math.sqrt(x)", doc: "Return the floating-point square root of x.", insert: "math.sqrt()", cursorBack: 1, tag: "math" },
    { name: "math.ceil", sig: "math.ceil(x)", doc: "Smallest integer greater than or equal to x.", insert: "math.ceil()", cursorBack: 1, tag: "math" },
    { name: "math.floor", sig: "math.floor(x)", doc: "Largest integer less than or equal to x.", insert: "math.floor()", cursorBack: 1, tag: "math" },
    { name: "collections.Counter", sig: "collections.Counter(iterable)", doc: "Count hashable items into a frequency map.", insert: "collections.Counter()", cursorBack: 1, tag: "collections" },
    { name: "collections.defaultdict", sig: "collections.defaultdict(default_factory)", doc: "Dictionary that auto-initializes missing keys.", insert: "collections.defaultdict()", cursorBack: 1, tag: "collections" },
    { name: "collections.deque", sig: "collections.deque(iterable=())", doc: "Double-ended queue with O(1) ends.", insert: "collections.deque()", cursorBack: 1, tag: "collections" },
  ],
  dart: [
    { name: "print", sig: "print(Object? object)", doc: "Print an object's string representation to stdout.", insert: "print()", cursorBack: 1, tag: "core" },
    { name: "stdin.readLineSync", sig: "stdin.readLineSync()", doc: "Read one line synchronously from standard input.", insert: "stdin.readLineSync()", cursorBack: 0, tag: "dart:io" },
    { name: "int.parse", sig: "int.parse(String source)", doc: "Parse a string as an integer (throws on invalid).", insert: "int.parse()", cursorBack: 1, tag: "core" },
    { name: "int.tryParse", sig: "int.tryParse(String source)", doc: "Parse an integer or return null if invalid.", insert: "int.tryParse()", cursorBack: 1, tag: "core" },
    { name: "double.parse", sig: "double.parse(String source)", doc: "Parse a string as a double.", insert: "double.parse()", cursorBack: 1, tag: "core" },
    { name: "double.tryParse", sig: "double.tryParse(String source)", doc: "Parse a double or return null if invalid.", insert: "double.tryParse()", cursorBack: 1, tag: "core" },
    { name: "List.generate", sig: "List.generate(length, (i) => ...)", doc: "Generate a list of given length by index.", insert: "List.generate()", cursorBack: 1, tag: "List" },
    { name: "List.filled", sig: "List.filled(length, fill)", doc: "Create a fixed-length list with a fill value.", insert: "List.filled()", cursorBack: 1, tag: "List" },
    { name: "map", sig: "iterable.map((e) => ...)", doc: "Transform each element lazily into a new Iterable.", insert: "map()", cursorBack: 1, tag: "Iterable" },
    { name: "where", sig: "iterable.where((e) => bool)", doc: "Filter elements matching a predicate.", insert: "where()", cursorBack: 1, tag: "Iterable" },
    { name: "fold", sig: "iterable.fold(init, (acc, e) => ...)", doc: "Combine elements starting from an initial value.", insert: "fold()", cursorBack: 1, tag: "Iterable" },
    { name: "reduce", sig: "iterable.reduce((a, b) => ...)", doc: "Combine elements of a non-empty iterable.", insert: "reduce()", cursorBack: 1, tag: "Iterable" },
    { name: "forEach", sig: "iterable.forEach((e) => ...)", doc: "Invoke a callback for each element.", insert: "forEach()", cursorBack: 1, tag: "Iterable" },
    { name: "any", sig: "iterable.any((e) => bool)", doc: "Check if at least one element matches.", insert: "any()", cursorBack: 1, tag: "Iterable" },
    { name: "every", sig: "iterable.every((e) => bool)", doc: "Check if all elements satisfy the predicate.", insert: "every()", cursorBack: 1, tag: "Iterable" },
    { name: "sort", sig: "list.sort([compare])", doc: "Sort a list in place.", insert: "sort()", cursorBack: 1, tag: "List" },
    { name: "contains", sig: "collection.contains(element)", doc: "Return true if the element is present.", insert: "contains()", cursorBack: 1, tag: "method" },
    { name: "split", sig: "str.split(pattern)", doc: "Split a string into a List<String>.", insert: "split()", cursorBack: 1, tag: "String" },
    { name: "join", sig: "iterable.join(separator = '')", doc: "Join elements into one string.", insert: "join()", cursorBack: 1, tag: "Iterable" },
    { name: "trim", sig: "str.trim()", doc: "Strip leading and trailing whitespace.", insert: "trim()", cursorBack: 0, tag: "String" },
    { name: "putIfAbsent", sig: "map.putIfAbsent(key, () => val)", doc: "Look up key or compute and store its value.", insert: "putIfAbsent()", cursorBack: 1, tag: "Map" },
    { name: "DateTime.now", sig: "DateTime.now()", doc: "Construct a DateTime for the current local time.", insert: "DateTime.now()", cursorBack: 0, tag: "core" },
  ],
  flutter: [
    { name: "MaterialApp", sig: "MaterialApp(home: ...)", doc: "Root widget providing Material theme and navigation.", insert: "MaterialApp()", cursorBack: 1, tag: "widget" },
    { name: "Scaffold", sig: "Scaffold(appBar: ..., body: ...)", doc: "Implements the basic Material visual layout structure.", insert: "Scaffold()", cursorBack: 1, tag: "widget" },
    { name: "AppBar", sig: "AppBar(title: Text(...))", doc: "Top Material application bar widget.", insert: "AppBar()", cursorBack: 1, tag: "widget" },
    { name: "Center", sig: "Center(child: ...)", doc: "Center a single child widget within itself.", insert: "Center()", cursorBack: 1, tag: "layout" },
    { name: "Container", sig: "Container(padding: ..., child: ...)", doc: "Convenience widget for painting, sizing, and positioning.", insert: "Container()", cursorBack: 1, tag: "layout" },
    { name: "Column", sig: "Column(children: [...])", doc: "Arrange children vertically in a flex layout.", insert: "Column(children: [])", cursorBack: 2, tag: "layout" },
    { name: "Row", sig: "Row(children: [...])", doc: "Arrange children horizontally in a flex layout.", insert: "Row(children: [])", cursorBack: 2, tag: "layout" },
    { name: "Expanded", sig: "Expanded(child: ...)", doc: "Expand a child inside a Row or Column to fill space.", insert: "Expanded()", cursorBack: 1, tag: "layout" },
    { name: "SizedBox", sig: "SizedBox(width: ..., height: ...)", doc: "Fixed-size box or spacer between widgets.", insert: "SizedBox()", cursorBack: 1, tag: "layout" },
    { name: "Padding", sig: "Padding(padding: ..., child: ...)", doc: "Inset a child widget by the given EdgeInsets.", insert: "Padding()", cursorBack: 1, tag: "layout" },
    { name: "ListView.builder", sig: "ListView.builder(itemCount: ..., itemBuilder: ...)", doc: "Lazily build a scrollable list of items.", insert: "ListView.builder()", cursorBack: 1, tag: "scroll" },
    { name: "SingleChildScrollView", sig: "SingleChildScrollView(child: ...)", doc: "Make a single overflowing child scrollable.", insert: "SingleChildScrollView()", cursorBack: 1, tag: "scroll" },
    { name: "Text", sig: "Text('...', style: TextStyle(...))", doc: "Display a run of styled text.", insert: "Text()", cursorBack: 1, tag: "widget" },
    { name: "ElevatedButton", sig: "ElevatedButton(onPressed: ..., child: ...)", doc: "Material elevated action button.", insert: "ElevatedButton()", cursorBack: 1, tag: "input" },
    { name: "TextField", sig: "TextField(controller: ..., decoration: ...)", doc: "Material text input field.", insert: "TextField()", cursorBack: 1, tag: "input" },
    { name: "Icon", sig: "Icon(Icons.star, size: 24)", doc: "Render a Material glyph icon.", insert: "Icon()", cursorBack: 1, tag: "widget" },
    { name: "Card", sig: "Card(child: ...)", doc: "Material surface card with rounded corners and elevation.", insert: "Card()", cursorBack: 1, tag: "widget" },
    { name: "setState", sig: "setState(() { ... })", doc: "Notify Flutter to rebuild this StatefulWidget.", insert: "setState(() {})", cursorBack: 2, tag: "state" },
    { name: "EdgeInsets.all", sig: "EdgeInsets.all(double value)", doc: "Equal insets on all four sides.", insert: "EdgeInsets.all()", cursorBack: 1, tag: "geometry" },
    { name: "EdgeInsets.symmetric", sig: "EdgeInsets.symmetric(horizontal: ..., vertical: ...)", doc: "Symmetrical horizontal and vertical insets.", insert: "EdgeInsets.symmetric()", cursorBack: 1, tag: "geometry" },
    { name: "TextStyle", sig: "TextStyle(fontSize: ..., fontWeight: ...)", doc: "Define font size, weight, and color for Text.", insert: "TextStyle()", cursorBack: 1, tag: "style" },
    { name: "MainAxisAlignment", sig: "MainAxisAlignment.center", doc: "Align children along the main axis of Row/Column.", insert: "MainAxisAlignment.", cursorBack: 0, tag: "enum" },
    { name: "CrossAxisAlignment", sig: "CrossAxisAlignment.start", doc: "Align children along the cross axis of Row/Column.", insert: "CrossAxisAlignment.", cursorBack: 0, tag: "enum" },
    { name: "StatelessWidget", sig: "class MyWidget extends StatelessWidget", doc: "Immutable widget without mutable internal state.", insert: "StatelessWidget", cursorBack: 0, tag: "class" },
    { name: "StatefulWidget", sig: "class MyWidget extends StatefulWidget", doc: "Widget whose State can change over its lifetime.", insert: "StatefulWidget", cursorBack: 0, tag: "class" },
  ],
  csharp: [
    { name: "Console.WriteLine", sig: "Console.WriteLine(value)", doc: "Write a value followed by a newline to stdout.", insert: "Console.WriteLine()", cursorBack: 1, tag: "System" },
    { name: "Console.Write", sig: "Console.Write(value)", doc: "Write a value to stdout without a trailing newline.", insert: "Console.Write()", cursorBack: 1, tag: "System" },
    { name: "Console.ReadLine", sig: "Console.ReadLine()", doc: "Read the next line of characters from stdin.", insert: "Console.ReadLine()", cursorBack: 0, tag: "System" },
    { name: "int.Parse", sig: "int.Parse(string s)", doc: "Convert a string representation to a 32-bit integer.", insert: "int.Parse()", cursorBack: 1, tag: "System" },
    { name: "int.TryParse", sig: "int.TryParse(string s, out int result)", doc: "Safely parse an int without throwing on invalid input.", insert: "int.TryParse()", cursorBack: 1, tag: "System" },
    { name: "double.Parse", sig: "double.Parse(string s)", doc: "Convert a string to a double-precision float.", insert: "double.Parse()", cursorBack: 1, tag: "System" },
    { name: "Convert.ToInt32", sig: "Convert.ToInt32(value)", doc: "Convert a base type or string to a 32-bit integer.", insert: "Convert.ToInt32()", cursorBack: 1, tag: "System" },
    { name: "Math.Max", sig: "Math.Max(val1, val2)", doc: "Return the larger of two numbers.", insert: "Math.Max()", cursorBack: 1, tag: "Math" },
    { name: "Math.Min", sig: "Math.Min(val1, val2)", doc: "Return the smaller of two numbers.", insert: "Math.Min()", cursorBack: 1, tag: "Math" },
    { name: "Math.Abs", sig: "Math.Abs(value)", doc: "Return the absolute value of a number.", insert: "Math.Abs()", cursorBack: 1, tag: "Math" },
    { name: "Math.Sqrt", sig: "Math.Sqrt(double d)", doc: "Return the square root of a number.", insert: "Math.Sqrt()", cursorBack: 1, tag: "Math" },
    { name: "Math.Pow", sig: "Math.Pow(double x, double y)", doc: "Raise x to the power y.", insert: "Math.Pow()", cursorBack: 1, tag: "Math" },
    { name: "string.IsNullOrEmpty", sig: "string.IsNullOrEmpty(value)", doc: "Check whether a string is null or empty.", insert: "string.IsNullOrEmpty()", cursorBack: 1, tag: "String" },
    { name: "string.IsNullOrWhiteSpace", sig: "string.IsNullOrWhiteSpace(value)", doc: "Check if a string is null, empty, or whitespace.", insert: "string.IsNullOrWhiteSpace()", cursorBack: 1, tag: "String" },
    { name: "string.Join", sig: "string.Join(separator, values)", doc: "Join elements of a sequence with a separator.", insert: "string.Join()", cursorBack: 1, tag: "String" },
    { name: "Split", sig: "str.Split(separator)", doc: "Split a string into an array of substrings.", insert: "Split()", cursorBack: 1, tag: "String" },
    { name: "Trim", sig: "str.Trim()", doc: "Remove leading and trailing whitespace.", insert: "Trim()", cursorBack: 0, tag: "String" },
    { name: "Substring", sig: "str.Substring(startIndex, length)", doc: "Extract a substring from this instance.", insert: "Substring()", cursorBack: 1, tag: "String" },
    { name: "Contains", sig: "collection.Contains(item)", doc: "Determine whether an element exists.", insert: "Contains()", cursorBack: 1, tag: "method" },
    { name: "Array.Sort", sig: "Array.Sort(array)", doc: "Sort the elements of a one-dimensional array in place.", insert: "Array.Sort()", cursorBack: 1, tag: "Array" },
    { name: "Array.Reverse", sig: "Array.Reverse(array)", doc: "Reverse the order of elements in an array.", insert: "Array.Reverse()", cursorBack: 1, tag: "Array" },
    { name: "Enumerable.Range", sig: "Enumerable.Range(start, count)", doc: "Generate a sequence of integral numbers.", insert: "Enumerable.Range()", cursorBack: 1, tag: "LINQ" },
    { name: "Select", sig: "seq.Select(x => ...)", doc: "Project each element of a sequence into a new form.", insert: "Select()", cursorBack: 1, tag: "LINQ" },
    { name: "Where", sig: "seq.Where(x => bool)", doc: "Filter a sequence based on a predicate.", insert: "Where()", cursorBack: 1, tag: "LINQ" },
    { name: "OrderBy", sig: "seq.OrderBy(x => key)", doc: "Sort elements in ascending order by key.", insert: "OrderBy()", cursorBack: 1, tag: "LINQ" },
    { name: "TryGetValue", sig: "dict.TryGetValue(key, out value)", doc: "Safely get a dictionary value if the key exists.", insert: "TryGetValue()", cursorBack: 1, tag: "Dictionary" },
    { name: "StringBuilder", sig: "new StringBuilder()", doc: "Mutable string buffer for efficient repeated appends.", insert: "StringBuilder()", cursorBack: 1, tag: "System.Text" },
  ],
};

let practiceHintsEnabled = (() => {
  try { return localStorage.getItem(PRACTICE_HINTS_KEY) !== "0"; } catch (_) { return true; }
})();
let suggestItems = [];
let suggestIndex = 0;
let suggestPrefixLen = 0;
let suggestMirror = null;

function syncHintsToggle() {
  if (!practiceHintsToggle) return;
  practiceHintsToggle.classList.toggle("is-on", practiceHintsEnabled);
  practiceHintsToggle.setAttribute("aria-pressed", practiceHintsEnabled ? "true" : "false");
  practiceHintsToggle.textContent = "";
  const dot = document.createElement("span");
  dot.className = "hints-dot";
  dot.setAttribute("aria-hidden", "true");
  practiceHintsToggle.append(dot, document.createTextNode(practiceHintsEnabled ? "Built-in hints: On" : "Built-in hints: Off"));
  if (!practiceHintsEnabled) hideSuggest();
}

function getPrefixToken(text, caret) {
  const before = text.slice(0, caret);
  const match = before.match(/[A-Za-z_][A-Za-z0-9_.]*$/);
  return match ? match[0] : "";
}

function findBuiltinMatches(lang, prefix, allowEmpty = false) {
  const pool = BUILTIN_HINTS[lang] || [];
  if (!prefix) return allowEmpty ? pool.slice(0, 8) : [];
  const q = prefix.toLowerCase();
  const scored = [];
  for (const item of pool) {
    const low = item.name.toLowerCase();
    if (low === q) continue;
    let rank = -1;
    if (low.startsWith(q)) rank = 0;
    else if (low.split(".").some((part) => part.startsWith(q))) rank = 1;
    else if (low.includes(q)) rank = 2;
    if (rank >= 0) scored.push({ item, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, 8).map((entry) => entry.item);
}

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

function positionSuggest(caret) {
  const surface = practiceSuggest.parentElement;
  if (!surface) return;
  const cs = getComputedStyle(practiceCode);
  const mirror = ensureSuggestMirror();
  const props = [
    "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "boxSizing", "tabSize",
  ];
  for (const prop of props) mirror.style[prop] = cs[prop];
  mirror.style.width = practiceCode.clientWidth + "px";
  mirror.textContent = practiceCode.value.slice(0, caret);
  const marker = document.createElement("span");
  marker.textContent = "|";
  mirror.appendChild(marker);

  const lineH = parseFloat(cs.lineHeight) || 22;
  const rawLeft = marker.offsetLeft - practiceCode.scrollLeft;
  const rawTop = marker.offsetTop - practiceCode.scrollTop + lineH + 4;
  const maxLeft = Math.max(8, surface.clientWidth - practiceSuggest.offsetWidth - 8);
  const left = Math.max(8, Math.min(rawLeft, maxLeft));
  const popupH = practiceSuggest.offsetHeight || 180;
  const top = rawTop + popupH > surface.clientHeight - 8
    ? Math.max(8, marker.offsetTop - practiceCode.scrollTop - popupH - 4)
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

function renderSuggest(items, prefixLen) {
  if (!practiceSuggest || !items.length) {
    hideSuggest();
    return;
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
  foot.textContent = "Tab or Enter to insert • ↑↓ to navigate • Esc to close";
  practiceSuggest.appendChild(foot);

  practiceSuggest.classList.remove("hidden");
  positionSuggest(practiceCode.selectionStart);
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
  if (!item) return;
  const caret = practiceCode.selectionStart;
  const start = caret - suggestPrefixLen;
  const val = practiceCode.value;
  practiceCode.value = val.slice(0, start) + item.insert + val.slice(practiceCode.selectionEnd);
  const nextCaret = start + item.insert.length - (item.cursorBack || 0);
  practiceCode.focus();
  practiceCode.setSelectionRange(nextCaret, nextCaret);
  practiceDrafts[practiceLang] = practiceCode.value;
  hideSuggest();
}

function updateSuggest(allowEmpty = false) {
  if (!practiceHintsEnabled || practiceCode.readOnly || practiceCode.selectionStart !== practiceCode.selectionEnd) {
    hideSuggest();
    return;
  }
  const prefix = getPrefixToken(practiceCode.value, practiceCode.selectionStart);
  const items = findBuiltinMatches(practiceLang, prefix, allowEmpty);
  if (!items.length) {
    hideSuggest();
    return;
  }
  suggestIndex = 0;
  renderSuggest(items, prefix.length);
}

practiceCode.addEventListener("input", () => {
  practiceDrafts[practiceLang] = practiceCode.value;
  updateSuggest(false);
});
practiceCode.addEventListener("scroll", () => {
  if (suggestItems.length) positionSuggest(practiceCode.selectionStart);
});
practiceCode.addEventListener("blur", () => {
  setTimeout(hideSuggest, 120);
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
    runPractice();
    return;
  }
  if (e.ctrlKey && e.code === "Space") {
    e.preventDefault();
    if (!practiceHintsEnabled) {
      practiceHintsEnabled = true;
      try { localStorage.setItem(PRACTICE_HINTS_KEY, "1"); } catch (_) {}
      syncHintsToggle();
    }
    updateSuggest(true);
    return;
  }
  if (suggestItems.length) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      suggestIndex = (suggestIndex + 1) % suggestItems.length;
      refreshSuggestSelection();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length;
      refreshSuggestSelection();
      return;
    }
    if ((e.key === "Tab" || e.key === "Enter") && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      acceptSuggest(suggestIndex);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      hideSuggest();
      return;
    }
  }
});
if (practiceHintsToggle) {
  practiceHintsToggle.onclick = () => {
    practiceHintsEnabled = !practiceHintsEnabled;
    try { localStorage.setItem(PRACTICE_HINTS_KEY, practiceHintsEnabled ? "1" : "0"); } catch (_) {}
    syncHintsToggle();
    practiceCode.focus();
  };
}
practiceDialog.addEventListener("cancel", (e) => {
  if (suggestItems.length) {
    e.preventDefault();
    hideSuggest();
  }
});
practiceDialog.addEventListener("close", () => {
  hideSuggest();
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
restore();
initAuth();
handleAuthReturn();
if (!handleGhReturn()) refreshGhUser();
autoResize();
