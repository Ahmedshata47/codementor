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

function missingImportsScript(code) {
  return [
    "import ast, importlib.util, sys",
    "names = set()",
    "try:",
    "    tree = ast.parse(" + JSON.stringify(code) + ")",
    "except SyntaxError:",
    "    tree = None",
    "if tree is not None:",
    "    for node in ast.walk(tree):",
    "        if isinstance(node, ast.Import):",
    "            for alias in node.names:",
    "                names.add(alias.name.split('.')[0])",
    "        elif isinstance(node, ast.ImportFrom):",
    "            if node.level == 0 and node.module:",
    "                names.add(node.module.split('.')[0])",
    "missing = []",
    "for name in sorted(names):",
    "    if name in sys.stdlib_module_names:",
    "        continue",
    "    try:",
    "        if importlib.util.find_spec(name) is not None:",
    "            continue",
    "    except Exception:",
    "        pass",
    "    missing.append(name)",
    "missing",
  ].join("\n");
}

async function loadImportedPackages(pyodide, code, id) {
  if (!/\b(?:import|from)\s+/.test(code)) return;

  self.postMessage({ id, type: "status", message: "Checking imports…" });
  try {
    await pyodide.loadPackagesFromImports(code);
  } catch (err) {
    self.postMessage({
      id,
      type: "stderr",
      text:
        "Package download failed: " +
        (err && err.message ? err.message : String(err)) +
        "\n",
    });
  }

  let missing = [];
  try {
    const result = await pyodide.runPythonAsync(missingImportsScript(code));
    missing = result && result.toJs ? result.toJs() : [];
    if (result && result.destroy) result.destroy();
  } catch (_) {
    missing = [];
  }
  if (!missing.length) return;

  try {
    await pyodide.loadPackage("micropip");
    const micropip = pyodide.pyimport("micropip");
    for (const name of missing) {
      self.postMessage({ id, type: "status", message: "Installing " + name + "…" });
      try {
        await micropip.install(name);
      } catch (_) {}
    }
    if (micropip.destroy) micropip.destroy();
  } catch (err) {
    self.postMessage({
      id,
      type: "stderr",
      text:
        "Could not install packages: " +
        (err && err.message ? err.message : String(err)) +
        "\n",
    });
  }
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

    await loadImportedPackages(pyodide, code, id);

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
