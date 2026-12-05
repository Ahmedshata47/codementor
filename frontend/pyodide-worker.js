import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

let pyodidePromise = null;
let initialized = false;
let inputLines = [];
let inputIndex = 0;
let currentId = null;
let lastStdout = "";
let pendingLine = "";

function boot() {
  if (!pyodidePromise) {
    pyodidePromise = loadPyodide({ indexURL: PYODIDE_BASE });
  }
  return pyodidePromise;
}

function prepareStdin(raw) {
  const normalized = String(raw ?? "").replace(/\r\n/g, "\n");
  inputLines = normalized === "" ? [] : normalized.replace(/\n$/, "").split("\n");
  inputIndex = 0;
}

function setInteractiveStdin(pyodide, sab) {
  const header = new Int32Array(sab, 0, 2);
  const payload = new Uint8Array(sab, 8);
  Atomics.store(header, 0, 0);
  Atomics.store(header, 1, 0);

  pyodide.setStdin({
    isatty: false,
    read(buf) {
      const promptText = lastStdout.replace(/\r?\n$/, "");
      self.postMessage({ id: currentId, type: "prompt", text: promptText });
      Atomics.store(header, 0, 1);
      while (true) {
        if (Atomics.load(header, 0) === 2) {
          const length = Atomics.load(header, 1);
          if (length > 0) buf.set(payload.subarray(0, length));
          Atomics.store(header, 0, 0);
          lastStdout = "";
          pendingLine = "";
          return length;
        }
        Atomics.wait(header, 0, 1, 100);
      }
    },
  });
}

self.onmessage = async (event) => {
  const { id, code, input, stdinSAB } = event.data || {};
  if (!id) return;
  currentId = id;
  lastStdout = "";
  pendingLine = "";

  try {
    if (!initialized) {
      self.postMessage({ id, type: "status", message: "Loading Python 3.14…" });
    }
    const pyodide = await boot();
    initialized = true;

    if (/\b(?:import|from)\s+/.test(code)) {
      self.postMessage({ id, type: "status", message: "Checking imports…" });
    }
    try {
      await pyodide.loadPackagesFromImports(code);
    } catch (pkgErr) {
      self.postMessage({
        id,
        type: "stderr",
        text: "Package download failed: " + (pkgErr && pkgErr.message ? pkgErr.message : String(pkgErr)) + "\n",
      });
    }

    self.postMessage({ id, type: "running" });

    prepareStdin(input);
    if (stdinSAB) {
      setInteractiveStdin(pyodide, stdinSAB);
    } else {
      pyodide.setStdin({
        isatty: false,
        stdin: () => (inputIndex < inputLines.length ? inputLines[inputIndex++] : null),
      });
    }
    const stdoutDecoder = new TextDecoder();
    pyodide.setStdout({
      write: (buffer) => {
        const text = stdoutDecoder.decode(buffer, { stream: true });
        if (text) {
          pendingLine += text;
          const nl = pendingLine.lastIndexOf("\n");
          lastStdout = nl >= 0 ? pendingLine.slice(nl + 1) : pendingLine;
          pendingLine = lastStdout;
          self.postMessage({ id, type: "stdout", text });
        }
        return buffer.length;
      },
    });
    pyodide.setStderr({
      batched: (text) => self.postMessage({ id, type: "stderr", text: text + "\n" }),
    });

    const namespace = pyodide.toPy({});
    try {
      await pyodide.runPythonAsync(code, { globals: namespace });
      self.postMessage({ id, type: "done" });
    } finally {
      namespace.destroy();
    }
  } catch (err) {
    self.postMessage({
      id,
      type: "error",
      message: err && err.message ? err.message : String(err),
    });
  }
};
