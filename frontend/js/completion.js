/* Hint popup, AI suggestions and editor keys. Loaded last: it starts the app. */

let practiceHintsEnabled = (() => {
  try { return localStorage.getItem(PRACTICE_HINTS_KEY) !== "0"; } catch (_) { return true; }
})();
let suggestItems = [];
let suggestIndex = 0;
let suggestPicked = false; // chosen on purpose: with the arrow keys, or opened with Ctrl+Space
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
  if (!practiceHintsEnabled) hideSuggest();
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
  if (lang === "python" && /^\s*(?:import|from)\s+[\w.]*$/.test(before.split("\n").pop())) {
    return { mode: "global", prefix, pool: PYTHON_COMMON_MODULES, allowEmpty: false, expr: "" };
  }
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
  suggestPicked = false;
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
    ? "Enter to insert • Tab for the AI text • ↑↓ navigate • Esc close"
    : "Enter to insert • ↑↓ to navigate • Esc to close";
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
  const start = target.selectionStart - suggestPrefixLen;
  target.setSelectionRange(start, target.selectionEnd);
  typeText(target, item.insert);
  const caret = start + item.insert.length - (item.cursorBack || 0);
  target.setSelectionRange(caret, caret);
  hideSuggest();
  scheduleGhost(target);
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
  suggestPicked = false;
  renderSuggest(items, ctx.prefix.length, target);
  if (practiceLang === "python") requestPythonCompletions(ctx, target, allowEmpty || ctx.allowEmpty);
}

const KEYWORDS = {
  python: "and as assert async await break class continue def del elif else except finally for from global if import in is lambda None nonlocal not or pass raise return True False try while with yield",
  dart: "as async await break case catch class const continue default do else enum extends false final finally for if import in is late new null required return static super switch this throw true try var void while",
  csharp: "as bool break case catch char class const continue default do double else enum false finally for foreach if in int is new null object out private protected public ref return static string struct switch this throw true try using var void while",
};
KEYWORDS.flutter = KEYWORDS.dart;

// Is the end of this code inside a "comment" or a string ("text")? Otherwise "".
function insideCommentOrText(code, lang) {
  const comment = lang === "python" ? "#" : "//";
  let quote = "";
  for (let i = 0; i < code.length; i++) {
    if (quote) {
      if (code[i] === "\\") i += 1;
      else if (code.startsWith(quote, i)) { i += quote.length - 1; quote = ""; }
      else if (code[i] === "\n" && quote.length === 1) quote = "";
    } else if (code.startsWith(comment, i)) {
      i = code.indexOf("\n", i);
      if (i === -1) return "comment";
    } else if (code[i] === '"' || code[i] === "'") {
      quote = code.startsWith(code[i].repeat(3), i) ? code[i].repeat(3) : code[i];
      i += quote.length - 1;
    }
  }
  return quote ? "text" : "";
}

// Enter picks the highlighted hint only while a word is still being typed. The
// list also holds loose matches, so without this `y = x` + Enter gives `y = xml`.
function enterPicksHint(target) {
  if (suggestPicked) return true;
  const before = getCodeContextBeforeCaret(target, target.selectionStart);
  if (insideCommentOrText(before, practiceLang)) return false;
  const word = (before.match(/[A-Za-z_][A-Za-z0-9_]*$/) || [""])[0];
  if (!word) return true; // right after a dot
  if (!suggestItems[suggestIndex].name.toLowerCase().startsWith(word.toLowerCase())) return false;
  const earlier = before.slice(0, before.length - word.length);
  const known = resolveCompletionContext(earlier, earlier.length, practiceLang).pool;
  const finished =
    KEYWORDS[practiceLang].split(" ").includes(word)
    || known.concat(suggestItems).some((item) => item.name === word)
    || new RegExp("\\b" + word + "\\b").test(earlier); // a name the student already used
  return !finished;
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
    suggestPicked = suggestItems.length > 0;
    return true;
  }
  if (!suggestItems.length || activeSuggestInput !== target) return false;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    suggestIndex = (suggestIndex + 1) % suggestItems.length;
    suggestPicked = true;
    refreshSuggestSelection();
    return true;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length;
    suggestPicked = true;
    refreshSuggestSelection();
    return true;
  }
  const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing;
  // Tab belongs to the AI text. Without any, it picks the hint as well.
  const aiTextShown = Boolean(ghostText && ghostInput === target);
  if (plain && ((e.key === "Enter" && enterPicksHint(target)) || (e.key === "Tab" && !aiTextShown))) {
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

// ── AI suggestions (grey text) ────────────────────────────────────────────
// All students share the limits of one API key, so requests are used sparingly:
// one at a time, none inside comments or strings, and an answer that arrives
// late is still used when it fits what was typed in the meantime.
const GHOST_WAIT_MS = 200;
const GHOST_WAIT_IN_WORD_MS = 450; // more letters are probably coming
const GHOST_TIMEOUT_MS = 10000;
const GHOST_PAUSE_MS = 10000; // after an error, for example a reached limit
const GHOST_MAX_OPTIONS = 4;
const GHOST_CACHE_LIMIT = 40;
let ghostTimer = null;
let ghostFlight = null; // the request that is on its way
let ghostPausedUntil = 0;
let ghostText = "";
let ghostCaret = 0;
let ghostInput = null;
let ghostSnapshot = "";
let ghostOptions = []; // suggestions for this place, for Alt+] and Alt+[
const ghostCache = new Map();

function ghostCacheGet(key) {
  if (!ghostCache.has(key)) return null;
  const val = ghostCache.get(key);
  ghostCache.delete(key);
  ghostCache.set(key, val);
  return val;
}

function ghostCacheSet(key, val) {
  ghostCache.delete(key);
  ghostCache.set(key, val);
  if (ghostCache.size > GHOST_CACHE_LIMIT) ghostCache.delete(ghostCache.keys().next().value);
}

function syncGhostScroll(target) {
  if (!practiceGhostInner || !target) return;
  practiceGhostInner.style.transform = `translate3d(${-target.scrollLeft}px, ${-target.scrollTop}px, 0)`;
}

// Take the grey text away. A request on its way goes on: its answer may still fit.
function hideGhost() {
  const target = ghostInput;
  ghostText = "";
  ghostCaret = 0;
  ghostInput = null;
  ghostSnapshot = "";
  ghostOptions = [];
  practiceGhost.classList.add("hidden");
  practiceGhost.classList.remove("shows-code");
  practiceGhostPrefix.textContent = "";
  practiceGhostSuffix.textContent = "";
  practiceGhostRest.textContent = "";
  if (target) {
    target.classList.remove("is-ghosting");
    if (target !== practiceCode) autoResizeCell(target);
  }
  updateSuggestFooter();
}

// Take the grey text away and forget about any request.
function clearGhost() {
  clearTimeout(ghostTimer);
  ghostTimer = null;
  if (ghostFlight) {
    ghostFlight.controller.abort();
    ghostFlight = null;
  }
  hideGhost();
}

function restOfLine(target, caret) {
  return target.value.slice(caret).split("\n")[0];
}

function canShowGhostAt(target, caret) {
  if (!target || ghostMode === "off" || target.readOnly) return false;
  if (target.selectionStart !== target.selectionEnd || target.selectionStart !== caret) return false;
  // At the end of a line, or with only closing brackets after the cursor.
  return /^\s*[)\]}]*\s*[:;,]?\s*$/.test(restOfLine(target, caret));
}

function renderGhost(target, caret, completion, options = [completion]) {
  if (!completion || !canShowGhostAt(target, caret)) {
    hideGhost();
    return;
  }
  const host = target.parentElement;
  if (practiceGhost.parentElement !== host) host.appendChild(practiceGhost);
  if (ghostInput && ghostInput !== target) ghostInput.classList.remove("is-ghosting");
  ghostInput = target;
  ghostCaret = caret;
  ghostText = completion;
  ghostSnapshot = target.value;
  ghostOptions = options;

  // A text box cannot make room for the suggestion. When there is code after the
  // cursor, hide the box's own text and draw all of it, moved aside, behind it.
  const after = target.value.slice(caret);
  const drawAll = after.trim() !== "";
  practiceGhostPrefix.textContent = target.value.slice(0, caret);
  practiceGhostSuffix.textContent = completion;
  practiceGhostRest.textContent = drawAll ? after : "";
  practiceGhost.classList.toggle("shows-code", drawAll);
  target.classList.toggle("is-ghosting", drawAll);
  practiceGhost.classList.remove("hidden");
  syncGhostScroll(target);
  updateSuggestFooter();

  if (target !== practiceCode) {
    const cs = getComputedStyle(target);
    const padV = (parseFloat(cs.paddingTop) || 12) + (parseFloat(cs.paddingBottom) || 12);
    autoResizeCell(target, Math.ceil(practiceGhostInner.offsetHeight + padV));
  }
}

function nextWordOf(text) {
  return (text.match(/^\s*(?:\w+|[^\w\s]+)/) || [text])[0];
}

function acceptGhost(target, wordOnly = false) {
  if (!ghostText || ghostInput !== target) return;
  const all = ghostText;
  const taken = wordOnly ? nextWordOf(all) : all;
  typeText(target, taken); // the rest of the suggestion stays, see continueGhost()
  hideSuggest();
  if (taken !== all) return;
  if (ghostMode === "copilot" && !restOfLine(target, target.selectionStart).trim()) {
    scheduleGhost(target, { nextLine: true });
  } else {
    clearGhost(); // this line is done: no request until the student goes on
  }
}

function checkGhostCaret(target) {
  if (!ghostText || ghostInput !== target) return;
  if (target.selectionStart !== target.selectionEnd || target.selectionStart !== ghostCaret) {
    clearGhost();
  }
}

// The student typed the next letters of the suggestion: keep the rest of it.
function continueGhost(target) {
  if (!ghostText || ghostInput !== target) return false;
  return showIfItFits(target, ghostCaret, ghostSnapshot, ghostText);
}

// Show `text`, suggested when the code was `snapshot`, minus what was typed since.
function showIfItFits(target, caret, snapshot, text) {
  const now = target.selectionStart;
  const typed = target.value.slice(caret, now);
  if (now < caret || target.value !== snapshot.slice(0, caret) + typed + snapshot.slice(caret)) return false;
  if (!text.startsWith(typed) || text.length <= typed.length) return false;
  renderGhost(target, now, text.slice(typed.length));
  return Boolean(ghostText);
}

// What to ask for this place. `lead` is text we add ourselves before the answer.
function ghostQuestion(target, nextLine) {
  const caret = target.selectionStart;
  const lead = nextLine ? newLineAfter(target.value.slice(0, caret)) : "";
  const prefix = getCodeContextBeforeCaret(target, caret) + lead;
  if (prefix.trim().length < 2 || insideCommentOrText(prefix, practiceLang)) return null;
  const body = {
    language: practiceLang,
    prefix: prefix.slice(-20000),
    suffix: target.value.slice(caret, caret + 1200),
    mode: ghostMode,
    instructions: ghostInstructions,
    model: usableGhostModel(),
    variables: isNotebookActive() ? pythonVars : "",
  };
  return { lead, body, key: JSON.stringify(body) };
}

function scheduleGhost(target, { nextLine = false } = {}) {
  clearTimeout(ghostTimer);
  if (continueGhost(target)) return;
  hideGhost();
  if (!target || !canShowGhostAt(target, target.selectionStart)) return;
  const question = ghostQuestion(target, nextLine);
  if (!question) return;

  const cached = ghostCacheGet(question.key);
  if (cached !== null) {
    if (cached) renderGhost(target, target.selectionStart, question.lead + cached);
    return;
  }
  const inWord = !nextLine && /\w$/.test(question.body.prefix);
  ghostTimer = setTimeout(() => askForGhost(target, question), inWord ? GHOST_WAIT_IN_WORD_MS : GHOST_WAIT_MS);
}

async function askForGhost(target, question) {
  if (ghostFlight) {
    ghostFlight.next = () => scheduleGhost(target); // asked again only if that answer does not fit
    return;
  }
  if (document.activeElement !== target) return;
  const { selectionStart: caret, value: snapshot } = target;
  const flight = await sendGhostRequest(question.body);
  if (!flight) return;
  if (flight.text !== null) ghostCacheSet(question.key, flight.text);
  const fits = flight.text && document.activeElement === target
    && showIfItFits(target, caret, snapshot, question.lead + flight.text);
  if (!fits && flight.next) flight.next();
}

// Returns null when nothing was sent, or when nobody waits for the answer any more.
async function sendGhostRequest(body) {
  if (ghostFlight || Date.now() < ghostPausedUntil) return null;
  const flight = { controller: new AbortController(), next: null, text: null };
  ghostFlight = flight;
  const timeout = setTimeout(() => flight.controller.abort(), GHOST_TIMEOUT_MS);
  const headers = { "Content-Type": "application/json" };
  if (appSession) headers.Authorization = "Bearer " + appSession;
  try {
    const res = await fetch(BACKEND_URL + "/api/complete", {
      method: "POST", headers, signal: flight.controller.signal, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      flight.text = typeof data.completion === "string" ? data.completion : "";
      setGhostProblem("");
      setGhostModelUsed(data.model || body.model, body.model);
    } else {
      ghostPausedUntil = Date.now() + GHOST_PAUSE_MS;
      setGhostProblem(res.status === 401
        ? "Sign in again to use AI suggestions."
        : errorText(data.detail, "AI suggestions are not working right now."));
    }
  } catch (_) {
    // Cancelled, too slow or offline: silently stay out of the way
  }
  clearTimeout(timeout);
  if (ghostFlight !== flight) return null;
  ghostFlight = null;
  return flight;
}

// Alt+] and Alt+[: move through suggestions, and ask for a new one at the end.
async function otherGhost(target, step) {
  const caret = target.selectionStart;
  const snapshot = target.value;
  const options = ghostInput === target ? ghostOptions : [];
  const index = options.indexOf(ghostText) + step;
  if (index >= 0 && index < options.length) {
    renderGhost(target, caret, options[index], options);
    return;
  }
  if (step < 0 || options.length >= GHOST_MAX_OPTIONS || ghostFlight || !canShowGhostAt(target, caret)) return;
  const question = ghostQuestion(target, ghostText.startsWith("\n"));
  if (!question) return;
  clearTimeout(ghostTimer);
  setPracticeState("Looking for another suggestion…", "busy");
  const flight = await sendGhostRequest({ ...question.body, avoid: options.map((text) => text.trim()) });
  if (!flight || target.value !== snapshot || target.selectionStart !== caret) {
    if (!ghostProblem) setPracticeState("Ready");
    return;
  }
  if (flight.text === null) return;
  setPracticeState(flight.text ? "Ready" : "No other suggestion");
  if (flight.text) renderGhost(target, caret, question.lead + flight.text, [...options, question.lead + flight.text]);
}

function handleGhostKeydown(e, target) {
  if (e.altKey && !e.ctrlKey && (e.code === "BracketRight" || e.code === "BracketLeft")) {
    e.preventDefault();
    otherGhost(target, e.code === "BracketRight" ? 1 : -1);
    return true;
  }
  if (!ghostText || ghostInput !== target) return false;
  const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
  // Enter is left alone on purpose: it never inserts AI text.
  if (plain && e.key === "Tab") {
    e.preventDefault();
    acceptGhost(target);
    return true;
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "ArrowRight") {
    e.preventDefault();
    acceptGhost(target, true);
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

// Insert text the way typing does, so Ctrl+Z still works.
function typeText(target, text) {
  // Moving the cursor away and back starts a new undo step. Otherwise one Ctrl+Z
  // removes the suggestion together with everything typed before it.
  const { selectionStart, selectionEnd } = target;
  target.setSelectionRange(0, 0);
  target.setSelectionRange(selectionStart, selectionEnd);
  if (document.execCommand(text ? "insertText" : "delete", false, text)) return;
  target.setRangeText(text, target.selectionStart, target.selectionEnd, "end");
  target.dispatchEvent(new Event("input", { bubbles: true }));
}

function indentUnit() {
  return practiceLang === "dart" || practiceLang === "flutter" ? "  " : "    ";
}

const PYTHON_BLOCK_START =
  /^\s*(?:async\s+)?(?:def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b.*:\s*(?:#.*)?$/;

// The line break and indentation to insert when a new line starts after this code.
function newLineAfter(before) {
  const line = before.split("\n").pop();
  const indent = line.match(/^[ \t]*/)[0];
  const inside = insideCommentOrText(before, practiceLang);
  if (inside === "text") return "\n" + indent;
  const python = practiceLang === "python";
  const opens = (python && PYTHON_BLOCK_START.test(line)) || (!inside && /[([{]\s*$/.test(line));
  if (opens) return "\n" + indent + indentUnit();
  if (python && /^\s*(?:return|break|continue|pass|raise)\b/.test(line) && !/[,\\]\s*$/.test(line)) {
    return "\n" + indent.slice(indentUnit().length); // nothing can follow in this block
  }
  return "\n" + indent;
}

// Enter keeps the indentation, Backspace removes a whole step of it, and a
// closing bracket on an empty line moves back to where its block started.
function handleTypingKeydown(e, target) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || target.readOnly) return false;
  const { selectionStart: start, selectionEnd: end, value } = target;
  const before = value.slice(0, start);
  if (e.key === "Enter") {
    e.preventDefault();
    const text = newLineAfter(before);
    const pair = before.slice(-1) + value.slice(end, end + 1);
    if (["()", "[]", "{}"].includes(pair)) {
      typeText(target, text + "\n" + before.split("\n").pop().match(/^[ \t]*/)[0]);
      target.setSelectionRange(start + text.length, start + text.length);
      scheduleGhost(target);
    } else {
      typeText(target, text);
    }
    return true;
  }
  const line = before.split("\n").pop();
  if (start !== end || !line || line.trim()) return false; // only on the spaces before the code
  const step = line.length % indentUnit().length || indentUnit().length;
  if (e.key === "Backspace" && /^ +$/.test(line) && step > 1) {
    e.preventDefault();
    target.setSelectionRange(start - step, start);
    typeText(target, "");
    return true;
  }
  if (/^[)\]}]$/.test(e.key) && line.length >= indentUnit().length && !insideCommentOrText(before, practiceLang)) {
    e.preventDefault();
    target.setSelectionRange(start - indentUnit().length, start);
    typeText(target, e.key);
    return true;
  }
  return false;
}

// Tab indents and Shift+Tab un-indents. Esc closes the window, so keyboard users
// are not stuck in the editor.
function handleIndentKeydown(e, target) {
  if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey || target.readOnly) return false;
  e.preventDefault();
  const unit = indentUnit();
  const { selectionStart: start, selectionEnd: end, value } = target;
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  if (!e.shiftKey && !value.slice(start, end).includes("\n")) {
    typeText(target, unit.slice((start - lineStart) % unit.length));
    return true;
  }
  const nextBreak = value.indexOf("\n", end);
  const blockEnd = nextBreak === -1 ? value.length : nextBreak;
  const lines = value.slice(lineStart, blockEnd).split("\n");
  const changed = lines.map((line) => (
    e.shiftKey ? line.replace(new RegExp("^ {1," + unit.length + "}|^\\t"), "") : (line ? unit + line : line)
  ));
  const block = changed.join("\n");
  if (block === lines.join("\n")) return true;
  const firstShift = changed[0].length - lines[0].length;
  target.setSelectionRange(lineStart, blockEnd);
  typeText(target, block);
  if (start === end) {
    const caret = Math.max(lineStart, start + firstShift);
    target.setSelectionRange(caret, caret);
  } else {
    target.setSelectionRange(lineStart, lineStart + block.length);
  }
  return true;
}

practiceCode.addEventListener("focus", () => {
  activeSuggestInput = practiceCode;
});
practiceCode.addEventListener("input", () => {
  saveCodeFrom(practiceCode);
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
  if (handleGhostKeydown(e, practiceCode)) return;
  if (handleIndentKeydown(e, practiceCode)) return;
  handleTypingKeydown(e, practiceCode);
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
let ghostModel = readStore(GHOST_MODEL_KEY, "default");
let ghostMode = (() => {
  const saved = readStore(GHOST_MODE_KEY);
  if (GHOST_MODES.has(saved)) return saved;
  // The hints button used to switch AI suggestions off too: respect that choice.
  return practiceHintsEnabled ? "coach" : "off";
})();
let ghostProblem = "";
let ghostNote = "";
let ghostInstructions = readStore(GHOST_RULES_KEY, "");

function isUsableModel(model) {
  return model.provider !== "groq" || authConfig.groq_configured;
}

// The chosen model, or the default one if the server does not offer it.
function usableGhostModel() {
  const model = (authConfig.completion_models || []).find((m) => m.id === ghostModel);
  return model && isUsableModel(model) ? model.id : "default";
}

// Say so when the server answered with another model than the chosen one.
function setGhostModelUsed(used, chosen) {
  const model = (authConfig.completion_models || []).find((m) => m.id === used);
  const note = used !== chosen && model ? "Chosen model is busy, using " + model.label : "";
  if (note === ghostNote) return;
  ghostNote = note;
  syncGhostRulesUi();
}

function setGhostProblem(message) {
  if (message === ghostProblem) return;
  ghostProblem = message;
  if (message) setPracticeState(message, "error");
  syncGhostRulesUi();
}

function syncGhostRulesUi() {
  if (ghostModelSelect && authConfig.completion_models && authConfig.completion_models.length) {
    ghostModelSelect.textContent = "";
    authConfig.completion_models.forEach((model) => {
      const usable = isUsableModel(model);
      const option = new Option(model.label + (usable ? "" : " - not set up"), model.id);
      option.disabled = !usable;
      ghostModelSelect.add(option);
    });
  }
  if (ghostModelSelect) ghostModelSelect.value = usableGhostModel();
  if (ghostModeSelect) ghostModeSelect.value = ghostMode;
  if (ghostInstructionsInput && ghostInstructionsInput.value !== ghostInstructions) {
    ghostInstructionsInput.value = ghostInstructions;
  }
  if (ghostRulesHint) ghostRulesHint.textContent = ghostProblem || ghostNote || "Tab: take it · Ctrl+→: one word · Alt+]: another";
  if (practiceRulesBtn) {
    const customized = usableGhostModel() !== "default" || ghostMode !== "coach" || Boolean(ghostInstructions.trim());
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
    ghostModel = ghostModelSelect.value || "default";
    ghostProblem = "";
    try { localStorage.setItem(GHOST_MODEL_KEY, ghostModel); } catch (_) {}
    ghostCache.clear();
    clearGhost();
    syncGhostRulesUi();
  };
}
if (ghostModeSelect) {
  ghostModeSelect.onchange = () => {
    ghostMode = GHOST_MODES.has(ghostModeSelect.value) ? ghostModeSelect.value : "coach";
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
    ghostMode = "coach";
    ghostInstructions = "";
    ghostProblem = "";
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
  // Leave Python alone when idle: the notebook still needs its variables.
  if (practiceBusy) stopPractice(true);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSidebar();
});

async function start() {
  const ghReturn = readGhReturn();
  handleAuthReturn();
  const ready = await initAuth();
  if (ready && ghReturn) finishGhReturn(ghReturn);
  else refreshGhUser();
}

function restore() {
  load();
  renderHistory();
  const lastId = readStore(userKey(ACTIVE_KEY));
  const target = conversations.find((c) => c.id === lastId) || sortedConversations()[0];
  if (target) openConversation(target.id);
  else startNewChat();
}

applyPracticeLangChrome(practiceLang);
syncHintsToggle();
syncGhostRulesUi();
showEmptyState();
autoResize();
start();
