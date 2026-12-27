/* CodeMentor frontend — plain JS, no build step. index.html loads these files in order.
   This one: settings, shared state, saved data and page elements. */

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
const GHOST_MODES = new Set(["coach", "builtins", "copilot", "off"]);
const PYTHON_MODE_KEY = "codementor_python_mode";
const NB_DRAFT_KEY = "codementor_nb_draft_v1";
const CODE_DRAFTS_KEY = "codementor_code_drafts_v1";
const LOGIN_NONCES_KEY = "codementor_login_nonces";
const GH_CLIENT_KEY = "codementor_gh_client";
const MAX_CHAT_MESSAGES = 40; // the server uses at most this many
const EMPTY_ANSWER = "(empty response)";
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
  csharp: "C# runs on wandbox.org, an outside service: your code and input are sent there. Leave out private data.",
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
const practiceDrafts = { ...PRACTICE_STARTERS };
let dartWasmPromise = null;
const dartPads = { dart: null, flutter: null };
let ghSession = null;
let ghLogin = "";
let ghPushing = false;
try {
  ghSession = sessionStorage.getItem(GH_SESSION_KEY);
} catch (_) {}
let authConfig = { google_client_id: "", google_nonce: "", require_auth: false, github_private_supported: false, groq_configured: false, completion_models: [] };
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
let nbCells = starterCells();

// ── STORAGE ───────────────────────────────────────────────────────────────
// What a student writes is stored per account, so the next person on a shared
// computer does not see it. accountId is "" when the server needs no sign-in.
let accountId = "";

function userKey(base) {
  return accountId ? base + "@" + accountId : base;
}

// Only keeps the email itself out of the key names; it is not a security feature.
function hashEmail(email) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (const ch of String(email).trim().toLowerCase()) {
    h1 = Math.imul(h1 ^ ch.codePointAt(0), 2654435761);
    h2 = Math.imul(h2 ^ ch.codePointAt(0), 1597334677);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

function readStore(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch (_) {
    return fallback;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (_) {
    return false;
  }
}

function dropStore(key) {
  try { localStorage.removeItem(key); } catch (_) {}
}

function readJson(key) {
  try { return JSON.parse(readStore(key, "null")); } catch (_) { return null; }
}

function userDataKeys() {
  return [
    STORAGE_KEY, ACTIVE_KEY, LEGACY_KEY, NB_DRAFT_KEY, CODE_DRAFTS_KEY, GH_PENDING_KEY, GH_REPO_KEY,
    ...["python", "python_nb", "dart", "flutter", "csharp"].map((lang) => GH_FILE_KEY + lang),
  ];
}

// Data saved before accounts were separated goes to the first account that signs in.
function adoptOldData() {
  if (!accountId) return;
  userDataKeys().forEach((base) => {
    const old = readStore(base);
    if (old === null) return;
    if (readStore(userKey(base)) === null) writeStore(userKey(base), old);
    dropStore(base);
  });
}

function starterCells() {
  return [
    { id: "nb-1", code: "nums = [1, 2, 3, 4]\nsquares = [n ** 2 for n in nums]\nsquares", exec: null, text: "", isError: false, images: [] },
    { id: "nb-2", code: "print(\"Total:\", sum(squares))", exec: null, text: "", isError: false, images: [] },
  ];
}

function cellsFrom(saved, idPrefix) {
  return saved.map((c, idx) => ({
    id: String(c.id || idPrefix + idx),
    code: String(c.code || ""),
    exec: null, // Python starts fresh, so no cell has run yet
    text: String(c.text || ""),
    isError: Boolean(c.isError),
    images: Array.isArray(c.images) ? c.images : [],
  }));
}

function saveNbDraft() {
  writeStore(userKey(NB_DRAFT_KEY), JSON.stringify(
    nbCells.map((c) => ({ id: c.id, code: c.code, text: c.text, isError: c.isError }))
  ));
}

function saveCodeDrafts() {
  writeStore(userKey(CODE_DRAFTS_KEY), JSON.stringify({ lang: practiceLang, code: practiceDrafts }));
}

// Save what is typed in the editor or in a notebook cell.
function saveCodeFrom(target) {
  if (target === practiceCode) {
    practiceDrafts[practiceLang] = target.value;
    saveCodeDrafts();
    return;
  }
  const card = target.closest(".nb-cell");
  const cell = card && nbCells.find((c) => c.id === card.dataset.cellId);
  if (!cell) return;
  cell.code = target.value;
  saveNbDraft();
}

// Put one account's chats and code on the screen.
function openAccount(email) {
  accountId = email ? hashEmail(email) : "";
  adoptOldData();
  const drafts = readJson(userKey(CODE_DRAFTS_KEY)) || {};
  Object.keys(PRACTICE_STARTERS).forEach((lang) => {
    const code = drafts.code && drafts.code[lang];
    practiceDrafts[lang] = typeof code === "string" && code.trim() ? code : PRACTICE_STARTERS[lang];
  });
  if (PRACTICE_STARTERS[drafts.lang]) practiceLang = drafts.lang;
  const cells = readJson(userKey(NB_DRAFT_KEY));
  nbCells = Array.isArray(cells) && cells.length ? cellsFrom(cells, "nb-saved-") : starterCells();
  nbExecCount = 0;
  practiceCode.value = practiceDrafts[practiceLang];
  applyPracticeLangChrome(practiceLang);
  restore();
}

// Take the account's chats and code off the screen (they stay saved).
function closeAccount() {
  accountId = "";
  conversations = [];
  currentId = null;
  history = [];
  Object.assign(practiceDrafts, PRACTICE_STARTERS);
  nbCells = starterCells();
  practiceCode.value = "";
  input.value = "";
  clearPracticeOutput("");
  if (notebookCellsEl) notebookCellsEl.innerHTML = "";
  chatTitle.textContent = "New chat";
  showEmptyState();
  renderHistory();
}

function errorText(detail, fallback) {
  if (typeof detail === "string" && detail) return detail;
  // FastAPI reports invalid input as a list of {loc, msg} objects.
  if (Array.isArray(detail) && detail.length) {
    return detail.map((d) => (d && d.msg) || "").filter(Boolean).join(" ") || fallback;
  }
  return fallback;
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
const practiceGhostRest = document.getElementById("practiceGhostRest");
const loginGate = document.getElementById("loginGate");
const loginWait = document.getElementById("loginWait");
const loginError = document.getElementById("loginError");
const userEmail = document.getElementById("userEmail");
const signOutBtn = document.getElementById("signOut");

const practiceBody = practiceDialog.querySelector(".practice-body");
