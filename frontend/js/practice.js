/* Practice lab: running Python, Dart, Flutter and C#. */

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
function echoInput(text) {
  const cell = nbRunningCellId && nbCells.find((c) => c.id === nbRunningCellId);
  if (cell) {
    cell.text += text;
    updateNotebookCellOutput(cell);
  } else {
    writePracticeOutput(text, "out");
  }
}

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
    echoInput(String(value) + "\n");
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
  if (!atEof) echoInput(line + "\n");
  Atomics.store(header, 1, Math.min(bytes.length, payload.length));
  Atomics.store(header, 0, 2);
  Atomics.notify(header, 0);
}

function handlePracticeMessage(msg) {
  if (!msg) return;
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
            // More hints arrived: keep the one the student already moved to.
            const chosen = suggestPicked && suggestItems[suggestIndex] ? suggestItems[suggestIndex].name : "";
            suggestIndex = Math.max(0, items.findIndex((item) => item.name === chosen));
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
      pythonVars = String(msg.vars || "");
      if (msg.type === "error" && cell) {
        cell.text += String(msg.message || "Python failed.") + "\n";
        cell.isError = true;
      }
      if (cell) {
        nbExecCount += 1;
        cell.exec = nbExecCount;
        updateNotebookCellOutput(cell);
      }
      nbRunningCellId = null;
      if (cell) {
        showCellStatus(cell);
        saveNbDraft();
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
      nbRunningCellId = null;
      nbRunQueue = [];
    } else {
      writePracticeOutput("Could not start Python. Check your connection and try again.\n", "error");
    }
    forgetKernel();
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
  if (practiceBusy) stopPractice(true);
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
  if (practiceBusy) stopPractice(false);
  hideSuggest();
  clearGhost();
  practiceLang = lang;
  applyPracticeLangChrome(lang);
  practiceCode.value = practiceDrafts[lang] || PRACTICE_STARTERS[lang];
  saveCodeDrafts();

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

  showPracticeOutput(true);
  clearPracticeOutput("");
  let stdin = "";
  if (csharpUsesStdin(code)) {
    const readLineCount = (code.match(/\bConsole\s*\.\s*ReadLine\s*\(/g) || []).length;
    const readKeyCount = (code.match(/\bConsole\s*\.\s*ReadKey\s*\(/g) || []).length;
    const max = Math.min(20, Math.max(1, readLineCount + readKeyCount));
    const lines = [];
    for (let i = 0; i < max; i++) {
      const label = readKeyCount && !readLineCount ? "Console.ReadKey (Cancel to stop)" : (i === 0 ? "Console input (Cancel to stop)" : "Console input line " + (i + 1) + " (Cancel to stop)");
      const value = window.prompt(label);
      if (value === null) {
        clearPracticeOutput("[stopped]\n");
        setPracticeState("Ready");
        return;
      }
      lines.push(String(value));
      writePracticeOutput(String(value) + "\n", "out");
      if (readKeyCount && !readLineCount) break;
      if (readLineCount && lines.length >= readLineCount) break;
    }
    stdin = lines.join("\n") + (lines.length ? "\n" : "");
  }

  practiceRunId += 1;
  const id = practiceRunId;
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
      forgetKernel();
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
