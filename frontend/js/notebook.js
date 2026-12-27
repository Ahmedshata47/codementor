/* Practice lab: opening the window, and the Python notebook. */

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
  if (practiceBusy) stopPractice(false);
  if (practiceLang === "python" && pythonMode === "notebook") {
    restartNotebookKernel(true);
    return;
  }
  practiceDrafts[practiceLang] = PRACTICE_STARTERS[practiceLang];
  practiceCode.value = PRACTICE_STARTERS[practiceLang];
  saveCodeDrafts();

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
      const cell = nbCells.find((c) => c.id === nbRunningCellId);
      nbRunningCellId = null;
      nbRunQueue = [];
      if (cell) showCellStatus(cell);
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
  nbRunQueue = nbRunQueue.filter((id) => id !== cellId);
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
  if (clearQueue) nbRunQueue = [];
  const cell = nbCells.find((c) => c.id === cellId);
  if (!cell || !cell.code.trim()) {
    runNextCell();
    return;
  }

  cell.pkgLog = "";
  cell.text = "";
  cell.isError = false;
  cell.images = [];
  nbRunningCellId = cell.id;
  updateNotebookCellOutput(cell);
  showCellStatus(cell);
  runPythonWorker(cell.code, true, true);
}

function runNextCell() {
  if (nbRunQueue.length) {
    runNotebookCell(nbRunQueue.shift(), false);
    return;
  }
  setPracticeBusy(false);
  setPracticeState("Ready");
}

// Python stopped, so its variables are gone. Do not let cells look as if they ran.
let pythonVars = ""; // names and types in the running notebook, for the AI suggestions

function forgetKernel() {
  pythonVars = "";
  const hadState = nbCells.some((c) => c.exec);
  nbExecCount = 0;
  nbCells.forEach((cell) => {
    cell.exec = null;
    showCellStatus(cell);
    updateNotebookCellOutput(cell);
  });
  if (hadState) setNotebookNotice("Python was stopped, so its variables are gone. Run your cells again from the top.");
}

function showCellStatus(cell) {
  const card = notebookCellsEl && notebookCellsEl.querySelector(`[data-cell-id="${cell.id}"]`);
  if (!card) return;
  const running = nbRunningCellId === cell.id;
  card.classList.toggle("is-running", running);
  card.querySelector(".nb-exec").textContent = cellLabel(cell);
}

function cellLabel(cell) {
  if (nbRunningCellId === cell.id) return "In [*]:";
  return cell.exec ? `In [${cell.exec}]:` : "In [ ]:";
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
    exec.textContent = cellLabel(cell);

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
      saveCodeFrom(ta);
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
      if (handleIndentKeydown(e, ta)) return;
      if (handleTypingKeydown(e, ta)) return;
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
