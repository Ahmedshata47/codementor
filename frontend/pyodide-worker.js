import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

let pyodidePromise = null;
let initialized = false;

function boot() {
  if (!pyodidePromise) {
    pyodidePromise = loadPyodide({ indexURL: PYODIDE_BASE });
  }
  return pyodidePromise;
}

self.onmessage = async (event) => {
  const { id, code } = event.data || {};
  if (!id) return;

  try {
    if (!initialized) {
      self.postMessage({ id, type: "status", message: "Loading Python 3.14…" });
    }
    const pyodide = await boot();
    initialized = true;
    self.postMessage({ id, type: "running" });

    pyodide.setStdout({
      batched: (text) => self.postMessage({ id, type: "stdout", text: text + "\n" }),
    });
    pyodide.setStderr({
      batched: (text) => self.postMessage({ id, type: "stderr", text: text + "\n" }),
    });

    await pyodide.runPythonAsync(code);
    self.postMessage({ id, type: "done" });
  } catch (err) {
    self.postMessage({
      id,
      type: "error",
      message: err && err.message ? err.message : String(err),
    });
  }
};
