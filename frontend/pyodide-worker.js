import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

let pyodidePromise = null;
let initialized = false;
let runnerReady = false;
let runner = null;
let mplPatched = false;
let inputLines = [];
let inputIndex = 0;
let currentId = null;
let lastStdout = "";
let pendingLine = "";
let stdinRemainder = null;

self.__codementorEmitImage = (dataUrl) => {
  if (currentId && dataUrl) {
    self.postMessage({ id: currentId, type: "image", dataUrl: String(dataUrl) });
  }
};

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

function ensureRunner(pyodide) {
  if (runnerReady) return;
  pyodide.runPython(`
import ast, inspect, os, types
os.environ["MPLBACKEND"] = "Agg"

__codementor_nb_ns = {"__name__": "__main__", "__file__": "notebook.py"}

def __codementor_describe(v):
    # Names, types and sizes only: never the student's data itself.
    kind = type(v)
    if isinstance(v, types.FunctionType):
        return "function" + str(inspect.signature(v))
    if hasattr(kind, "columns") and hasattr(kind, "dtypes"):
        columns = [str(c) for c in list(v.columns)[:12]]
        return f"{kind.__name__}, {len(v)} rows, columns: " + ", ".join(columns)
    if hasattr(kind, "shape") and hasattr(kind, "dtype"):
        return f"{kind.__name__} shape {tuple(v.shape)} {v.dtype}"
    if kind in (list, tuple, set, dict, str):
        return f"{kind.__name__}, {len(v)} items" if kind is not str else "str"
    return "class" if isinstance(v, type) else kind.__name__

def __codementor_vars():
    lines = []
    for name, v in list(__codementor_nb_ns.items()):
        if name.startswith("_") or isinstance(v, types.ModuleType):
            continue
        if isinstance(v, (type, types.FunctionType, types.BuiltinFunctionType)) and getattr(v, "__module__", "") != "__main__":
            continue  # imported: the import line already tells the AI
        try:
            text = __codementor_describe(v)
        except Exception:
            text = type(v).__name__
        lines.append(f"{name}: {text}"[:200].replace("\\n", " "))
    return "\\n".join(lines[-25:])

async def __codementor_run(source, keep_state=False, echo_expr=False):
    ns = __codementor_nb_ns if keep_state else {"__name__": "__main__", "__file__": "main.py"}
    tree = ast.parse(source, filename="<exec>", mode="exec")
    last_expr = None
    if echo_expr and tree.body and isinstance(tree.body[-1], ast.Expr):
        last_expr = ast.Expression(body=tree.body.pop().value)
        ast.fix_missing_locations(last_expr)

    if tree.body:
        code = compile(tree, "<exec>", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
        result = eval(code, ns, ns)
        if result is not None and hasattr(result, "__await__"):
            await result

    if last_expr is not None:
        expr_code = compile(last_expr, "<exec>", "eval", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
        val = eval(expr_code, ns, ns)
        if val is not None and hasattr(val, "__await__"):
            val = await val
        if val is not None:
            print(repr(val))
`);
  runnerReady = true;
  runner = pyodide;
}

// What exists in the notebook now. Sent along when a cell has finished.
function notebookVars(keepState) {
  if (!keepState || !runnerReady) return "";
  try {
    return String(runner.runPython("__codementor_vars()"));
  } catch (_) {
    return "";
  }
}

async function ensureMatplotlibAgg(pyodide, code) {
  const needsMpl =
    mplPatched ||
    /\bmatplotlib\b|\bpyplot\b|\bplt\b/.test(String(code || ""));
  if (!needsMpl) return;

  try {
    await pyodide.runPythonAsync(`
import importlib.util, sys
if "matplotlib" in sys.modules or importlib.util.find_spec("matplotlib") is not None:
    import io, base64, js, matplotlib
    matplotlib.use("Agg", force=True)
    import matplotlib.pyplot as plt

    def __codementor_flush_plots(*args, **kwargs):
        fignums = list(plt.get_fignums())
        for num in fignums:
            fig = plt.figure(num)
            buf = io.BytesIO()
            fig.savefig(buf, format="png", dpi=140, bbox_inches="tight")
            buf.seek(0)
            b64 = base64.b64encode(buf.read()).decode("ascii")
            js.__codementorEmitImage("data:image/png;base64," + b64)
        if fignums:
            plt.close("all")

    plt.show = __codementor_flush_plots
`);
    mplPatched = true;
  } catch (_) {}
}

async function getMissingImports(pyodide, code) {
  try {
    const result = await pyodide.runPythonAsync(missingImportsScript(code));
    const list = result && result.toJs ? result.toJs() : [];
    if (result && result.destroy) result.destroy();
    return Array.from(list || []);
  } catch (_) {
    return [];
  }
}

async function loadImportedPackages(pyodide, code, id) {
  if (!/\b(?:import|from)\s+/.test(code)) return;

  self.postMessage({ id, type: "status", message: "Checking imports…" });
  const initialMissing = await getMissingImports(pyodide, code);
  let emittedHeader = false;
  const emitPkg = (line) => {
    if (!emittedHeader && initialMissing.length) {
      emittedHeader = true;
      self.postMessage({
        id,
        type: "pkglog",
        text:
          "PS> pip install " + initialMissing.join(" ") + "\n" +
          "Collecting " + initialMissing.join(", ") + "...\n",
      });
    }
    self.postMessage({ id, type: "pkglog", text: line });
  };

  try {
    await pyodide.loadPackagesFromImports(code, {
      messageCallback: (msg) => {
        const text = String(msg || "").trim();
        if (!text) return;
        if (/^Loading\s+/i.test(text)) {
          const rest = text.replace(/^Loading\s+/i, "");
          emitPkg("  Downloading " + rest + " (Pyodide)...\n");
          self.postMessage({ id, type: "status", message: "Downloading " + rest + "…" });
        } else if (/^Loaded\s+/i.test(text)) {
          const rest = text.replace(/^Loaded\s+/i, "");
          emitPkg("  Successfully installed " + rest + "\n");
        } else {
          emitPkg("  " + text + "\n");
        }
      },
      errorCallback: (err) => {
        const text = String(err || "").trim();
        if (text) emitPkg("  WARNING: " + text + "\n");
      },
    });
  } catch (err) {
    const msg = "Package download failed: " + (err && err.message ? err.message : String(err)) + "\n";
    emitPkg("  ERROR: " + msg);
    self.postMessage({ id, type: "stderr", text: msg });
  }

  const missing = await getMissingImports(pyodide, code);
  if (!missing.length) {
    if (emittedHeader) emitPkg("All packages ready.\n");
    return;
  }

  try {
    emitPkg("  Bootstrapping micropip for PyPI packages...\n");
    await pyodide.loadPackage("micropip", {
      messageCallback: (msg) => {
        const text = String(msg || "").trim();
        if (text) emitPkg("  " + text + "\n");
      },
    });
    const micropip = pyodide.pyimport("micropip");
    const failed = [];
    for (const name of missing) {
      self.postMessage({ id, type: "status", message: "Installing " + name + "…" });
      emitPkg("  Downloading " + name + " from PyPI...\n");
      try {
        await micropip.install(name);
        emitPkg("  Successfully installed " + name + "\n");
      } catch (pkgErr) {
        failed.push(name);
        const raw = String(pkgErr && pkgErr.message ? pkgErr.message : pkgErr);
        const m = raw.match(/(?:ValueError|RuntimeError|ImportError|OSError): [^\n]+/);
        const detail = m ? m[0] : raw.split("\n").filter(Boolean).slice(-1)[0].slice(0, 280);
        emitPkg("  ERROR: Could not install " + name + " (" + detail + ")\n");
        const unsupported = /pure python|no pure python wheel|native|wasm|can't find a pure python 3 wheel|no matching distribution/i.test(raw);
        if (unsupported) {
          const lname = String(name).toLowerCase();
          const hints = {
            streamlit: "Streamlit needs a local Python server and isn't supported in the browser lab. Run it on your computer with: pip install streamlit && streamlit run app.py",
            django: "Django needs a local server/database setup and isn't supported in the browser lab.",
            flask: "Flask needs a local server and isn't supported in the browser lab.",
            tensorflow: "TensorFlow isn't supported in the browser Python lab.",
            torch: "PyTorch isn't supported in the browser Python lab.",
          };
          emitPkg("  Note: " + (hints[lname] || (name + " isn't supported in the in-browser Python lab (it needs native/system packages). Try a pure-Python package, or run it locally.")) + "\n");
        }
      }
    }
    if (micropip.destroy) micropip.destroy();
    if (emittedHeader) {
      if (failed.length) emitPkg("Some packages could not be installed: " + failed.join(", ") + ".\n");
      else emitPkg("All packages ready.\n");
    }
  } catch (err) {
    const msg = "Could not install packages: " + (err && err.message ? err.message : String(err)) + "\n";
    emitPkg("  ERROR: " + msg);
    self.postMessage({ id, type: "stderr", text: msg });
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
      // Serve the overflow of a previous long line first, so nothing typed is
      // lost and buf.set() can never exceed the buffer CPython hands us.
      if (stdinRemainder && stdinRemainder.length) {
        const n = Math.min(stdinRemainder.length, buf.length);
        buf.set(stdinRemainder.subarray(0, n));
        stdinRemainder = n < stdinRemainder.length ? stdinRemainder.slice(n) : null;
        return n;
      }
      const promptText = lastStdout.replace(/\r?\n$/, "");
      self.postMessage({ id: currentId, type: "prompt", text: promptText });
      Atomics.store(header, 0, 1);
      while (true) {
        if (Atomics.load(header, 0) === 2) {
          const length = Math.max(0, Math.min(Atomics.load(header, 1), payload.length));
          let n = 0;
          if (length > 0) {
            n = Math.min(length, buf.length);
            buf.set(payload.subarray(0, n));
            // Copy the bytes that did not fit; slice() detaches them from the
            // shared buffer before the main thread reuses it.
            stdinRemainder = n < length ? payload.slice(n, length) : null;
          } else {
            stdinRemainder = null;
          }
          Atomics.store(header, 0, 0);
          lastStdout = "";
          pendingLine = "";
          return n;
        }
        Atomics.wait(header, 0, 1, 100);
      }
    },
  });
}

self.onmessage = async (event) => {
  const { id, type, code, input, stdinSAB, args, keepState, echoExpr, expr, prefix } = event.data || {};
  if (type === "complete") {
    try {
      const pyodide = await boot();
      initialized = true;
      ensureRunner(pyodide);
      const q = String(prefix || "");
      const ex = String(expr || "");
      pyodide.globals.set("__codementor_expr", ex);
      pyodide.globals.set("__codementor_prefix", q);
      const items = await pyodide.runPythonAsync(`
import inspect, builtins, keyword, sys, importlib, re
__cm_items = []
__cm_q = __codementor_prefix
__cm_expr = __codementor_expr
__cm_obj = None
if __cm_expr and re.match(r"^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)*$", __cm_expr):
    __cm_parts = __cm_expr.split(".")
    __cm_head = __cm_parts[0]
    __cm_cur = __codementor_nb_ns.get(__cm_head)
    if __cm_cur is None:
        __cm_cur = getattr(builtins, __cm_head, None)
    if __cm_cur is None:
        try:
            __cm_cur = importlib.import_module(__cm_head)
        except Exception:
            __cm_cur = None
    for __cm_attr in __cm_parts[1:]:
        if __cm_cur is None:
            break
        try:
            __cm_cur = getattr(__cm_cur, __cm_attr)
        except Exception:
            __cm_cur = None
    __cm_obj = __cm_cur
else:
    __cm_obj = None

def __cm_kind(v):
    try:
        if inspect.ismodule(v): return "module"
        if inspect.isclass(v): return "class"
        if callable(v): return "fn"
    except Exception:
        pass
    return "var"

def __cm_sig(name, v):
    try:
        if callable(v) and not inspect.isclass(v):
            s = str(inspect.signature(v))
            return name + s
    except Exception:
        pass
    return name

def __cm_doc(v):
    try:
        d = inspect.getdoc(v) or ""
        return d.splitlines()[0][:120]
    except Exception:
        return ""

if __cm_obj is not None:
    try:
        names = dir(__cm_obj)
    except Exception:
        names = []
    for name in names:
        if __cm_q and not name.lower().startswith(__cm_q.lower()): 
            continue
        if not __cm_q and name.startswith("_"):
            continue
        try:
            v = getattr(__cm_obj, name)
        except Exception:
            v = None
        k = __cm_kind(v)
        __cm_items.append({"name": name, "sig": __cm_sig(name, v), "doc": __cm_doc(v) or ("Attribute on " + type(__cm_obj).__name__), "tag": type(__cm_obj).__name__, "kind": k, "insert": name + ("()" if k == "fn" else ""), "cursorBack": 1 if k == "fn" else 0})
else:
    __cm_seen = set()
    def __cm_add(name, v, tag="py"):
        if name in __cm_seen: return
        if __cm_q and not name.lower().startswith(__cm_q.lower()): return
        __cm_seen.add(name)
        k = __cm_kind(v)
        __cm_items.append({"name": name, "sig": __cm_sig(name, v), "doc": __cm_doc(v) or (k + " available in notebook"), "tag": tag, "kind": k, "insert": name + ("()" if k == "fn" else ""), "cursorBack": 1 if k == "fn" else 0})
    for name, v in __codementor_nb_ns.items():
        if name.startswith("__codementor_"): continue
        __cm_add(name, v, "nb")
    for name in dir(builtins):
        if name.startswith("_") and __cm_q == "": continue
        try: v = getattr(builtins, name)
        except Exception: v = None
        __cm_add(name, v, "builtin")
    for name in keyword.kwlist:
        if __cm_q and not name.lower().startswith(__cm_q.lower()): continue
        if name in __cm_seen: continue
        __cm_seen.add(name)
        __cm_items.append({"name": name, "sig": name, "doc": "Python keyword.", "tag": "kw", "kind": "kw", "insert": name, "cursorBack": 0})
    for name in getattr(sys, "stdlib_module_names", []):
        if __cm_q and not name.lower().startswith(__cm_q.lower()): continue
        if name in __cm_seen: continue
        __cm_seen.add(name)
        __cm_items.append({"name": name, "sig": name, "doc": "Python stdlib module (import to use).", "tag": "module", "kind": "module", "insert": name, "cursorBack": 0})

__cm_items[:120]
`);
      const jsItems = (items && items.toJs) ? items.toJs({ dict_converter: Object.fromEntries }) : [];
      if (items && items.destroy) items.destroy();
      const plain = Array.from(jsItems || []).map((it) => ({
        name: String(it.name || ""),
        sig: String(it.sig || it.name || ""),
        doc: String(it.doc || ""),
        tag: String(it.tag || "py"),
        insert: String(it.insert || it.name || ""),
        cursorBack: Number(it.cursorBack || 0),
      })).filter((it) => it.name);
      if (id) self.postMessage({ id, type: "complete", items: plain, expr: ex, prefix: q });
    } catch (err) {
      if (id) self.postMessage({ id, type: "complete", items: [], expr: String(expr || ""), prefix: String(prefix || ""), error: String(err && err.message ? err.message : err) });
    }
    return;
  }

  if (!id) return;
  currentId = id;
  lastStdout = "";
  pendingLine = "";
  stdinRemainder = null;

  try {
    if (!initialized) {
      self.postMessage({ id, type: "status", message: "Loading Python 3.14…" });
    }
    const pyodide = await boot();
    initialized = true;

    ensureRunner(pyodide);
    await loadImportedPackages(pyodide, code, id);
    await ensureMatplotlibAgg(pyodide, code);

    const argv = ["main.py"].concat(
      Array.isArray(args) ? args.map((value) => String(value)) : []
    );
    pyodide.runPython("import sys\nsys.argv = " + JSON.stringify(argv));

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

    pyodide.globals.set("__codementor_source", code);
    pyodide.globals.set("__codementor_keep_state", Boolean(keepState));
    pyodide.globals.set("__codementor_echo_expr", Boolean(echoExpr));
    const outcome = await pyodide.runPythonAsync(`
__codementor_result = ""
try:
    await __codementor_run(__codementor_source, __codementor_keep_state, __codementor_echo_expr)
    if "__codementor_flush_plots" in globals():
        __codementor_flush_plots()
except SystemExit as e:
    message = "" if e.code is None or isinstance(e.code, int) else str(e.code)
    __codementor_result = "exit:" + message
__codementor_result
`);
    const text = String(outcome || "");
    if (text.startsWith("exit:")) {
      const message = text.slice(5);
      if (message) self.postMessage({ id, type: "stderr", text: message + "\n" });
      self.postMessage({ id, type: "exited", vars: notebookVars(keepState) });
    } else {
      self.postMessage({ id, type: "done", vars: notebookVars(keepState) });
    }
  } catch (err) {
    self.postMessage({
      id,
      type: "error",
      message: String(err && err.message ? err.message : err),
      vars: notebookVars(keepState),
    });
  }
};
