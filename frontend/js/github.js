/* Practice lab: GitHub, .ipynb export and "Ask tutor". */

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
  if (!ghSession) return;
  const headers = ghHeaders();
  ghClearSession();
  try {
    await fetch(BACKEND_URL + "/auth/github/logout", { method: "POST", headers });
  } catch (_) {}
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
  const shown = practiceOutput.textContent;
  return shown === practicePromptFor(practiceLang) ? "" : shown; // nothing has run yet
}

function codeBlock(text) {
  // The fence must be longer than any run of backticks inside the code.
  const longest = Math.max(2, ...(text.match(/`+/g) || []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return fence + "\n" + text + "\n" + fence + "\n";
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
  msg += "Code (" + lang + "):\n" + codeBlock(truncateForChat(code, 4000));
  if (includeOut && out) {
    msg += "\nOutput" + (state ? " (" + state + ")" : "") + ":\n" + codeBlock(truncateForChat(out, 2000));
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
  if (!writeStore(userKey(GH_PENDING_KEY), JSON.stringify(payload))) {
    payload.cells = payload.cells.map((c) => ({ ...c, images: [] })); // plots can be too big to store
    writeStore(userKey(GH_PENDING_KEY), JSON.stringify(payload));
  }
  saveNbDraft();
  saveCodeDrafts();
}

function ghRestorePendingPractice() {
  const pending = readJson(userKey(GH_PENDING_KEY));
  dropStore(userKey(GH_PENDING_KEY));
  if (!pending || !PRACTICE_STARTERS[pending.lang]) return false;
  practiceLang = pending.lang;
  if (pending.mode === "notebook" || pending.mode === "editor") {
    pythonMode = pending.mode;
    try { localStorage.setItem(PYTHON_MODE_KEY, pythonMode); } catch (_) {}
  }
  if (Array.isArray(pending.cells) && pending.cells.length) {
    nbCells = cellsFrom(pending.cells, "nb-restored-");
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
  // GitHub's answer must carry this value back, or it is not our own login.
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const client = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  writeStore(GH_CLIENT_KEY, client);
  window.location.href = BACKEND_URL + "/auth/github/login?client=" + client;
}

function practiceGhPath(lang, fileName) {
  const folder = lang === "flutter" ? "practice/lib" : "practice";
  return folder + "/" + (fileName || ghDefaultFileName(lang));
}

function ghFileStorageKey(lang) {
  return userKey(GH_FILE_KEY + (lang === "python" && isNotebookActive() ? "python_nb" : lang));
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

  let repo = readStore(userKey(GH_REPO_KEY), "");
  repo = window.prompt("GitHub repository name (new or existing):", repo || "codementor-practice");
  if (repo === null) return;
  repo = repo.trim() || "codementor-practice";
  writeStore(userKey(GH_REPO_KEY), repo);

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
          requireSignIn("Sign in again to push to GitHub. Your code is saved.");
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
        requireSignIn("Sign in again to push to GitHub. Your code is saved.");
      }
      setPracticeState("Error", "error");
      return;
    }
    if (!res.ok) throw new Error(errorText(data.detail, "Push failed."));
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

// Read what GitHub's login sent back in the address bar, then remove it.
function readGhReturn() {
  const params = new URLSearchParams(location.hash.slice(1));
  const sid = params.get("gh");
  const error = params.get("gh_error");
  if (!sid && !error) return null;
  window.history.replaceState(null, "", location.pathname + location.search);
  const expected = readStore(GH_CLIENT_KEY);
  dropStore(GH_CLIENT_KEY);
  // Not started in this browser: a link could carry somebody else's GitHub session.
  if (!expected || (sid && params.get("client") !== expected)) return null;
  if (sid) {
    ghSession = sid;
    try { sessionStorage.setItem(GH_SESSION_KEY, sid); } catch (_) {}
  }
  return { error };
}

function finishGhReturn({ error }) {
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
}
