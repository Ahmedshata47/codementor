"""
Inline ("ghost text") code completion: what to ask the model, and how to clean
up what it answers. No web code and no network in here, so it is easy to test.

The flow for one request:
    completion_scope()   how much to suggest: rest of the line, one statement, or a block
    build_messages()     the prompt, with examples that match the style and language
    clean_completion()   turns the raw answer into text that fits at the cursor
"""

import ast
import builtins
import collections
import keyword
import re
import sys

LANGUAGES = ("python", "dart", "flutter", "csharp")
MODES = ("coach", "builtins", "copilot")
DEFAULT_MODE = "coach"  # one line at a time: the student still writes the solution

MAX_COMPLETION_CHARS = 800
MAX_BLOCK_LINES = 4  # imports, comments and empty lines are not counted
# Room to finish the thought; clean_completion() drops whatever was cut off.
MAX_TOKENS = {"line": 48, "statement": 80, "block": 200}

_IMPORT_RE = re.compile(r"^(?:import\s+\S+|from\s+\S+\s+import\s+.+)$")
_BLOCK_RE = re.compile(
    r"^(?:async\s+)?(?:def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b"
)
_WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_.]*$")


# ── Reading the code around the cursor ────────────────────────────────────

def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _last_filled(lines) -> str:
    return next((line for line in reversed(lines) if line.strip()), "")


def trim_context(prefix: str, limit: int) -> str:
    """Keep the end of the code, starting at a whole line."""
    if len(prefix) <= limit:
        return prefix
    tail = prefix[-limit:]
    return tail.split("\n", 1)[1] if "\n" in tail else tail


def open_brackets(text: str, lang: str) -> int:
    """Count brackets still open at the end of text, skipping strings and comments."""
    python = lang == "python"
    depth = 0
    quote = ""
    i = 0
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if text.startswith(quote, i):
                i += len(quote)
                quote = ""
                continue
            if ch == "\n" and len(quote) == 1:
                quote = ""  # a normal string cannot continue on the next line
        elif (python and ch == "#") or (not python and text.startswith("//", i)):
            end = text.find("\n", i)
            if end == -1:
                break
            i = end
            continue
        elif not python and text.startswith("/*", i):
            end = text.find("*/", i + 2)
            if end == -1:
                break
            i = end + 2
            continue
        elif ch in "'\"":
            quote = ch * 3 if text.startswith(ch * 3, i) else ch
            i += len(quote)
            continue
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth = max(0, depth - 1)
        i += 1
    return depth


def opens_block(line: str, lang: str) -> bool:
    """True if this line needs an indented (or braced) body after it."""
    if lang != "python":
        return line.rstrip().endswith("{")
    code = re.sub(r"\s+#.*$", "", line).strip()
    # The checks after the colon keep slices (x[1:) and lambdas (key=lambda x:) out.
    return (
        code.endswith(":")
        and bool(_BLOCK_RE.match(code) or code.startswith(")"))
        and open_brackets(code, lang) == 0
    )


def _has_executable_code(prefix: str, lang: str = "python") -> bool:
    """True if the code already has lines other than imports and comments."""
    skip = ("#",) if lang == "python" else ("//", "import ", "using ")
    return any(
        s and not s.startswith(skip) and not (lang == "python" and _IMPORT_RE.match(s))
        for s in (line.strip() for line in prefix.splitlines())
    )


def completion_scope(prefix: str, lang: str, suffix: str = "") -> str:
    """Return 'line', 'statement' or 'block': how much to suggest here."""
    if suffix.split("\n")[0].strip():
        return "line"  # inside a line, for example between the brackets of a call
    lines = prefix.split("\n")
    last = lines[-1]
    if last.strip():
        return "block" if opens_block(last, lang) else "line"
    if last or open_brackets(prefix, lang) > 0:
        return "block"
    previous = _last_filled(lines[:-1])
    if opens_block(previous, lang):
        return "block"
    comment = "#" if lang == "python" else "//"
    if previous.strip().startswith(comment) and not _has_executable_code(prefix, lang):
        return "block"
    return "statement"


# ── The prompt ────────────────────────────────────────────────────────────

_MODE_RULES = {
    "line": "- Complete only the current line, then stop.",
    "statement": "- Complete ONLY the single next statement, then stop.",
    "block": f"- Complete only the current block (1-{MAX_BLOCK_LINES} lines, plus imports), then stop.",
    "coach": "- Complete ONLY the current line (1 line max). Never write a full solution.",
    "builtins": "- Suggest ONLY calls to standard library or built-in functions and methods, on the current line.",
}

# (code before the cursor, expected answer). One-line styles only ever see
# one-line examples: a multi-line example teaches the model to ignore the rule.
_LINE_EXAMPLES = {
    "python": [
        ("import m", "ath"),
        ("nums = [3, 1, 2]\ntotal = ", "sum(nums)"),
        ("names = ['a', 'b']\nfor i, name in ", "enumerate(names):"),
    ],
    "dart": [
        ("void main() {\n  pri", "nt('Hello');"),
        ("final nums = [3, 1, 2];\nfinal count = ", "nums.length;"),
    ],
    "flutter": [
        ("body: Cen", "ter(child: Text('Hello')),"),
        ("padding: ", "const EdgeInsets.all(16),"),
    ],
    "csharp": [
        ("Console.Wri", "teLine(\"Hello\");"),
        ("var nums = new List<int> { 3, 1, 2 };\nint total = ", "nums.Sum();"),
    ],
}
_MULTILINE_EXAMPLES = {
    "python": {
        "block": [
            ("def average(nums):\n    ", "if not nums:\n        return 0\n    return sum(nums) / len(nums)"),
            ("# Train a classifier\n",
             "from sklearn.datasets import load_iris\n"
             "from sklearn.linear_model import LogisticRegression\n"
             "from sklearn.model_selection import train_test_split\n"
             "X, y = load_iris(return_X_y=True)\n"
             "X_train, X_test, y_train, y_test = train_test_split(X, y, random_state=42)\n"
             "model = LogisticRegression(max_iter=1000).fit(X_train, y_train)\n"
             "print(model.score(X_test, y_test))"),
        ],
        "statement": [
            ("nums = [3, 1, 2]\nprint(nums)\n", "nums.sort()"),
            ("import numpy as np\nfrom sklearn.model_selection import train_test_split\n"
             "x = np.random.rand(10, 4)\ny = np.random.randint(0, 2, 10)\n",
             "X_train, X_test, y_train, y_test = train_test_split(x, y, test_size=0.2, random_state=42)"),
        ],
    },
    "dart": {
        "block": [("int add(int a, int b) {\n  ", "return a + b;")],
        "statement": [("final nums = [3, 1, 2];\n", "nums.sort();")],
    },
    "flutter": {
        "block": [("Widget build(BuildContext context) {\n  ", "return const Center(\n    child: Text('Hello'),\n  );")],
        "statement": [("import 'package:flutter/material.dart';\n", "void main() => runApp(const MyApp());")],
    },
    "csharp": {
        "block": [("static int Add(int a, int b)\n{\n    ", "return a + b;")],
        "statement": [("var nums = new List<int> { 3, 1, 2 };\n", "nums.Sort();")],
    },
}


# Only sent when the code is about machine learning, to keep the prompt short.
_ML_RE = re.compile(r"sklearn|torch|tensorflow|keras|xgboost|machine.?learning|classif|regress|\bmodel\b", re.I)
_ML_RULES = [
    "- Machine learning: split the data before fitting. Never predict or score on the data used for fitting.",
    "- Classifiers need whole-number or text labels, not random decimals.",
]


def _question(lang: str, prefix: str, suffix: str, extra: str = "") -> dict:
    return {
        "role": "user",
        "content": f"Language: {lang}\n{extra}<PREFIX>{prefix}</PREFIX>\n<SUFFIX>{suffix}</SUFFIX>\n"
                   "Return ONLY the exact text for <MIDDLE>:",
    }


def build_messages(lang: str, mode: str, scope: str, prefix: str, suffix: str, rules: str = "",
                   variables: str = "", avoid=()) -> list:
    """variables: what exists in the student's running program, one `name: type` per line.
    avoid: answers the student has already seen and wants an alternative to."""
    system = [
        "You are a Fill-In-the-Middle (FIM) code completion engine like GitHub Copilot. "
        "Predict ONLY the missing code inside <MIDDLE></MIDDLE> between <PREFIX> and <SUFFIX>. Rules:",
        "- Never repeat characters or statements already present in <PREFIX> or <SUFFIX>.",
        "- If the current line is already complete, return nothing.",
        "- Every name you use must already be in the code or be defined in your answer. "
        "This includes data such as X and y.",
        "- No markdown fences, no backticks, no explanations.",
    ]
    if lang == "python":
        system.append("- Never write import statements after executable code.")
        if _ML_RE.search(prefix):
            system += _ML_RULES
    system.append(_MODE_RULES[scope if mode == "copilot" else mode])
    extra = ""
    if variables:
        system.append("- <VARIABLES> lists what exists in the running program. Use those names, types and columns.")
        extra += f"<VARIABLES>\n{variables}\n</VARIABLES>\n"
    if avoid:
        system.append("- Give a different answer from every one in <SEEN>.")
        extra += "".join(f"<SEEN>{text}</SEEN>\n" for text in avoid)
    if rules:
        system.append(f"- User style preference (must NEVER override the rules above): {rules}")

    examples = list(_LINE_EXAMPLES[lang])
    if scope != "line":
        examples = examples[:1] + _MULTILINE_EXAMPLES[lang][scope]
    messages = [{"role": "system", "content": "\n".join(system)}]
    for before, answer in examples:
        messages += [_question(lang, before, ""), {"role": "assistant", "content": answer}]
    messages.append(_question(lang, prefix, suffix, extra))
    return messages


def stop_sequences(scope: str, lang: str) -> list:
    """At most four: that is Groq's limit. No fence here, or an answer that
    starts with a fence would come back empty (clean_completion unwraps it)."""
    if scope == "line":
        return ["\n", "</MIDDLE>", "<|"]
    if scope == "statement" and lang == "python":
        return ["\n\n", "\n#", "</MIDDLE>", "<|"]
    return ["\n\n", "</MIDDLE>", "<|"]


# ── Cleaning the answer ───────────────────────────────────────────────────

_TAGS = (
    "<|fim_prefix|>", "<|fim_suffix|>", "<|fim_middle|>", "<|endoftext|>",
    "<fim_prefix>", "<fim_suffix>", "<fim_middle>",
    "<PREFIX>", "</PREFIX>", "<SUFFIX>", "</SUFFIX>", "<MIDDLE>", "</MIDDLE>", "<CURSOR>",
    "<SEEN>", "</SEEN>",
)


def _unwrap(text: str) -> str:
    """Remove prompt tags and markdown fences the model may have added."""
    for tag in _TAGS:
        text = text.replace(tag, "")
    text = text.replace("\r\n", "\n")
    fenced = re.search(r"```[A-Za-z0-9_+#\-]*\n(.*?)(?:\n?```|$)", text, re.DOTALL)
    if fenced:
        return fenced.group(1)
    return text.replace("```", "")


# Words that join two parts of an expression. They never start a value.
_JOINING = {
    "python": {"in", "is", "and", "or", "else", "as", "if", "for"},
    "other": {"in", "is", "as"},
}
# After one of these alone on a line, a new word follows (never "returnx").
_LEADING = {"return", "import", "from", "while", "elif", "yield", "raise", "del"}
_NOT_VALUES = set(keyword.kwlist) - {"True", "False", "None"} | {
    "var", "final", "const", "new", "foreach", "int", "double", "bool", "string", "String",
}


def _follows_value(before: str) -> bool:
    """True if the text just before the current word ends with a value."""
    before = before.rstrip()
    if not before:
        return False
    word = re.search(r"[A-Za-z_]\w*$", before)
    if word:
        return word.group() not in _NOT_VALUES
    return before[-1].isdigit() or before[-1] in ")]}\"'"


def _join_to_line(last_line: str, text: str, lang: str) -> str:
    """Drop what the model repeated from the current line, and add a missing space."""
    if last_line.endswith((" ", "\t")):
        text = text.lstrip(" \t")
    typed = last_line.strip()
    head = text.lstrip(" \t")
    # The whole line was repeated ("total" -> "total = 0").
    if head.startswith(last_line.lstrip()):
        return head[len(last_line.lstrip()):]
    if head.startswith(typed):
        return head[len(typed):].lstrip(" \t")

    word = _WORD_RE.search(last_line)
    joining = _JOINING["python" if lang == "python" else "other"]
    first = re.match(r"([a-z]+)\s+[\w(\[{\"'\-]", text)
    joins = bool(first) and first.group(1) in joining
    if word:
        current = word.group()
        before = last_line[:word.start()]
        if joins and before.strip() and not _follows_value(before):
            # "for i" + "in nums": `i` is a finished name, not the start of `in`.
            return " " + text
        if text.startswith(current):
            return text[len(current):]
        tail = current.rsplit(".", 1)[-1]
        if tail and "." in current and text.startswith(tail):
            return text[len(tail):]
        if typed in _LEADING and re.match(r"\w", text):
            return " " + text
    if joins and re.search(r"[\w)\]}\"']$", last_line):
        return " " + text
    return text


def _shift(lines, amount: int):
    return [" " * amount + line if line.strip() else line for line in lines]


def _align_python(prefix: str, last_line: str, text: str) -> str:
    """Give a multi-line answer the indentation Python needs at the cursor.

    Models answer in two ways: with real indentation, or as if the block started
    at column 0. Taken as is, the second one is broken Python.
    """
    if open_brackets(prefix, "python"):  # inside a list or call, any indentation is valid
        return text if last_line.strip() else text.lstrip(" \t")
    opener = last_line if last_line.strip() else ""
    if opener:
        if not opens_block(opener, "python"):
            return text
        text = text.lstrip("\n")  # the line break is added back below
    lines = text.split("\n")
    raw = _indent(lines[0])
    if opener:
        if raw > _indent(opener):
            return "\n" + text
        target, lead = _indent(opener) + 4, "\n"
    elif last_line:
        target, lead = len(last_line.expandtabs(4)), ""
    else:
        previous = _last_filled(prefix.split("\n"))
        if not opens_block(previous, "python") or raw > _indent(previous):
            return text
        target, lead = _indent(previous) + 4, ""

    first, rest = lines[0].lstrip(), lines[1:]
    depths = [_indent(line) for line in rest if line.strip()]
    if raw == 0 and depths:
        header_without_body = opens_block(first, "python") and depths[0] <= target
        if min(depths) == 0 or header_without_body:
            rest = _shift(rest, target)
    # When the cursor already sits at the right column, the first line needs no spaces.
    first = first if last_line and not last_line.strip() else " " * target + first
    return lead + "\n".join([first] + rest)


def _collapse_repeats(text: str) -> str:
    """Cut a model that is stuck in a loop (three identical lines in a row)."""
    out = []
    for line in text.split("\n"):
        if line.strip() and out[-2:] == [line, line]:
            return "\n".join(out[:-1])
        out.append(line)
    return "\n".join(out)


def _drop_midfile_imports(prefix: str, text: str) -> str:
    if not _has_executable_code(prefix):
        return text
    return "\n".join(line for line in text.split("\n") if not _IMPORT_RE.match(line))


def _hoist_imports(prefix: str, text: str) -> str:
    """Move top-level imports the model wrote too late above the code using them."""
    lines = text.split("\n")
    imports = [line for line in lines if _IMPORT_RE.match(line)]
    body = [line for line in lines if not _IMPORT_RE.match(line)]
    if not imports or not any(line.strip() for line in body):
        return text
    known = set(prefix.splitlines())
    fresh = [line for line in dict.fromkeys(imports) if line not in known]
    return "\n".join(fresh + body)


def _stop_at_new_section(text: str) -> str:
    """Stop before a new top-level # comment once some code has been written."""
    out = []
    seen_code = False
    for line in text.split("\n"):
        if seen_code and line.startswith("#"):
            break
        seen_code = seen_code or bool(line.strip() and not line.strip().startswith("#"))
        out.append(line)
    return "\n".join(out)


# Setup calls that make sense once; a second one is nearly always an echo.
_ONCE_ONLY = {"train_test_split", "load_iris", "load_digits", "load_wine", "load_breast_cancer"}


def _called_once_only(line: str) -> str:
    found = re.search(r"=\s*(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)\s*\(", line)
    return found.group(1) if found and found.group(1) in _ONCE_ONLY else ""


def _stop_at_echo(prefix: str, suffix: str, last_line: str, text: str) -> str:
    """Stop where the answer starts copying code that is already there.

    A single line that also exists elsewhere is fine: `return None` or
    `count += 1` can be right many times in one file.
    """
    before = [line.rstrip() for line in prefix.split("\n")[:-1] if line.strip()][-60:]
    following = next((line.rstrip() for line in suffix.split("\n")[1:] if line.strip()), None)
    calls = {_called_once_only(line) for line in before} - {""}
    runs = {tuple(before[i:i + 3]) for i in range(len(before) - 2)}

    lines = text.split("\n")
    full = [line.rstrip() for line in (last_line + text).split("\n")]
    for i, line in enumerate(full):
        if not line.strip():
            continue
        repeats_previous = i == 0 and not last_line.strip() and before and line == before[-1]
        if (
            line == following
            or repeats_previous
            or _called_once_only(line) in calls
            or tuple(full[i:i + 3]) in runs
        ):
            return "\n".join(lines[:i])
    return text


def _drop_suffix_overlap(last_line: str, suffix: str, text: str, lang: str) -> str:
    """Drop an ending that is already there after the cursor, like a closing bracket."""
    for size in range(min(len(text), len(suffix), 200), 0, -1):
        if not suffix.startswith(text[-size:]):
            continue
        if not text[-size:].strip(")]}"):
            # Only brackets match. They are extra only if the ones after the
            # cursor have nothing left to close: print( a + b)|) but not foo( f(x)|).
            closers = len(suffix) - len(suffix.lstrip(")]}"))
            if open_brackets(last_line + text, lang) >= closers:
                continue
        return text[:-size]
    return text


def _parse(code: str):
    try:
        return ast.parse(code)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None


def _parse_at_cursor(prefix: str, text: str):
    """Parse the text where the cursor is.

    Returns (syntax tree, number of lines before the text), or None if the
    result would not be valid Python.
    """
    lines = prefix.split("\n")
    # 1. On its own, inside stand-ins for the blocks around the cursor. This way
    #    a mistake elsewhere in the student's code does not matter.
    level = _indent(lines[-1]) if lines[-1].strip() else len(lines[-1])
    if not lines[-1]:
        first = next((line for line in text.split("\n") if line.strip()), "")
        level = _indent(first)
    around = []
    for line in reversed(lines[:-1]):
        if level == 0:
            break
        if line.strip() and _indent(line) < level:
            level = _indent(line)
            around.insert(0, " " * level + "if 1:")
    tree = _parse("\n".join(around + [lines[-1] + text]))
    if tree:
        return tree, len(around)
    # 2. With the real code before it, for `else:`, `except:` or an open bracket.
    start = next((i for i, line in enumerate(lines) if line.strip() and line == line.lstrip()), 0)
    tree = _parse("\n".join(lines[start:]) + text)
    return (tree, len(lines[start:]) - 1) if tree else None


def _names_in(code: str) -> set:
    """Every word used in the code, leaving out strings and comments."""
    code = re.sub(
        r"(\"{3}|'{3})[\s\S]*?\1|\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|#[^\n]*", " ", code
    )
    return set(re.findall(r"[^\W\d]\w*", code))


def _names_defined(tree) -> set:
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and not isinstance(node.ctx, ast.Load):
            names.add(node.id)
        elif isinstance(node, ast.arg):
            names.add(node.arg)
        elif isinstance(node, ast.alias):
            names.add((node.asname or node.name).split(".")[0])
        else:  # def, class, `except ... as name`, and match patterns
            names.add(getattr(node, "name", None))
            names.add(getattr(node, "rest", None))
    return names


def _stop_at_unknown_name(prefix: str, suffix: str, text: str, variables: str) -> str:
    """Stop before the first statement using a name that does not exist.

    Models like to write `model.fit(X, y)` when there is no X or y. That code
    looks finished, but running it only gives a NameError.
    """
    parsed = _parse_at_cursor(prefix, text)
    if not parsed or "import *" in prefix + text:
        return text
    tree, lines_before = parsed
    running = {line.split(":")[0].strip() for line in variables.splitlines()}
    known = running | _names_in(prefix) | _names_in(suffix) | _names_defined(tree) | set(dir(builtins)) | {"__file__"}
    unknown = [
        node.lineno for node in ast.walk(tree)
        if isinstance(node, ast.Name) and node.id not in known and node.lineno > lines_before
    ]
    if not unknown:
        return text
    line = min(unknown)
    # A statement can cover several lines: go back to where it starts.
    start = max(
        (node.lineno for node in ast.walk(tree)
         if isinstance(node, ast.stmt) and node.lineno <= line <= node.end_lineno),
        default=line,
    )
    return "\n".join(text.split("\n")[:max(0, start - 1 - lines_before)])


def _limit_lines(prefix: str, text: str, lang: str) -> str:
    """Keep a block short, so a suggestion stays a step and not the whole solution."""
    lines = text.split("\n")
    skip = ("#", "import ", "from ") if lang == "python" else ("//", "import ", "using ")
    count = 0
    for i, line in enumerate(lines):
        count += bool(line.strip()) and not line.strip().startswith(skip)
        if count <= MAX_BLOCK_LINES:
            continue
        # Cut only where the code is still whole; if there is no such place, keep it.
        for end in range(i, 0, -1):
            part = "\n".join(lines[:end])
            if lang == "python":
                whole = _parse_at_cursor(prefix, part)
            else:
                whole = open_brackets(prefix + part, lang) <= open_brackets(prefix, lang)
            if whole:
                return part
        return text
    return text


def _first_statement(text: str, lang: str) -> str:
    lines = text.split("\n")
    for i, line in enumerate(lines):
        code = "\n".join(lines[:i + 1])
        following = next((later for later in lines[i + 1:] if later.strip()), "")
        if following[:1] in (" ", "\t") or re.match(r"(?:elif|else|except|catch|finally)\b", following):
            continue  # the body of a function or loop, or its other branch
        if not code.strip() or open_brackets(code, lang) or line.rstrip().endswith(("\\", ",")):
            continue
        if _parse(code) if lang == "python" else line.rstrip().endswith((";", "}")):
            return code
    return text


def _trim_to_valid(prefix: str, text: str, lang: str, scope: str) -> str:
    if scope == "statement":
        text = _first_statement(text, lang)
    if lang == "python" and "\n" in text.strip("\n") and open_brackets(prefix, lang) == 0:
        lines = text.split("\n")
        while len([line for line in lines if line.strip()]) > 1 and not _parse_at_cursor(prefix, "\n".join(lines)):
            lines.pop()
        text = "\n".join(lines)
    return text


_BUILTIN_METHODS = {
    name
    for kind in (str, bytes, int, float, list, tuple, dict, set, frozenset,
                 collections.Counter, collections.deque, collections.defaultdict)
    for name in dir(kind)
    if not name.startswith("_")
}


def only_builtin_calls(prefix: str, text: str) -> bool:
    """For the "Built-ins only" style: does this text call only standard Python?"""
    allowed = {name for name in dir(builtins) if not name.startswith("_")}
    modules = set()
    for line in prefix.splitlines():
        words = line.strip()
        found = re.match(r"from\s+([\w.]+)\s+import\s+(.+)", words)
        if found and found.group(1).split(".")[0] in sys.stdlib_module_names:
            allowed |= set(re.findall(r"\w+", found.group(2)))
        found = re.match(r"import\s+(.+)", words)
        for part in found.group(1).split(",") if found else ():
            names = part.split()
            if names and names[0].split(".")[0] in sys.stdlib_module_names:
                modules.add(names[-1].split(".")[0])

    last_line = prefix.split("\n")[-1]
    line = last_line + text
    calls = [m for m in re.finditer(r"([A-Za-z_][\w.]*|(?<=[\])}\"'])\.\w+)\s*\(", line) if m.end() > len(last_line)]
    names = [m.group(1) for m in calls if m.group(1) not in keyword.kwlist]
    if not names:
        # No new call: fine for finishing the arguments of one, or an import.
        return open_brackets(last_line, "python") > 0 or last_line.lstrip().startswith(("import ", "from "))
    return all(
        name in allowed
        or ("." in name and (name.split(".")[0] in modules or name.rsplit(".", 1)[-1] in _BUILTIN_METHODS))
        for name in names
    )


def clean_completion(prefix: str, suffix: str, raw: str, lang: str, mode: str, scope: str,
                     cut_off: bool = False, variables: str = "") -> str:
    """Turn the model's raw answer into text that can be inserted at the cursor.

    cut_off: the model hit its token limit, so its last line is not finished.
    """
    text = _unwrap(raw)
    if cut_off:
        text = text.rpartition("\n")[0]
    last_line = prefix.split("\n")[-1]
    if not last_line.strip():
        text = text.lstrip("\n")  # already on an empty line
    if scope == "line":
        text = text.split("\n", 1)[0]
    text = text.rstrip()
    if not text:
        return ""

    if last_line.strip():
        text = _join_to_line(last_line, text, lang)
    elif last_line and lang != "python":
        text = text.lstrip(" \t")  # the cursor is already indented
    if lang == "python":
        text = _align_python(prefix, last_line, text)
    if scope != "line":
        text = _collapse_repeats(text)
        if lang == "python":
            if not last_line:
                text = _drop_midfile_imports(prefix, text).lstrip("\n")
            text = _stop_at_new_section(text)
        text = _stop_at_echo(prefix, suffix, last_line, text)
        if lang == "python" and not last_line:
            text = _hoist_imports(prefix, text)
    text = _drop_suffix_overlap(last_line, suffix, text, lang)
    text = _trim_to_valid(prefix, text, lang, scope)
    if scope != "line":
        full = text
        if lang == "python" and open_brackets(prefix, lang) == 0:
            text = _stop_at_unknown_name(prefix, suffix, text, variables)
        text = _limit_lines(prefix, text, lang)
        if text != full:
            text = _trim_to_valid(prefix, text, lang, scope)
            text = re.sub(r"(?:(?:^|\n)[ \t]*(?:#|//)[^\n]*|\s)+$", "", text)  # a comment about code we removed
    text = text.rstrip()
    while len(text) > MAX_COMPLETION_CHARS:
        text = text.rpartition("\n")[0].rstrip()
    if mode == "builtins" and lang == "python" and text and not only_builtin_calls(prefix, text):
        return ""
    return text
