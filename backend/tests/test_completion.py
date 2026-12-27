"""Unit tests for the inline completion logic (no network, no API key).

Run from the backend/ directory:  python tests/test_completion.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from completion import (  # noqa: E402
    _LINE_EXAMPLES,
    _MULTILINE_EXAMPLES,
    LANGUAGES,
    build_messages,
    clean_completion,
    completion_scope,
    open_brackets,
    stop_sequences,
    trim_context,
)

results = []


def check(name, got, want):
    ok = got == want
    print(("PASS " if ok else "FAIL ") + name)
    if not ok:
        print("  got : " + repr(got) + "\n  want: " + repr(want))
    results.append(ok)


def clean(prefix, raw, suffix="", lang="python", mode="copilot", cut_off=False):
    scope = completion_scope(prefix, lang) if mode == "copilot" else "line"
    return clean_completion(prefix, suffix, raw, lang, mode, scope, cut_off)


# ── How much to suggest ──────────────────────────────────────────────────
for name, prefix, lang, want in [
    ("half a line", "x = le", "python", "line"),
    ("new top-level line", "x = 1\n", "python", "statement"),
    ("after a block header", "def f():\n", "python", "block"),
    ("header with a comment", "if x:  # why\n", "python", "block"),
    ("header over several lines", "def f(\n    a,\n):\n", "python", "block"),
    ("inside an indented block", "def f():\n    ", "python", "block"),
    ("inside open brackets", "nums = [\n", "python", "block"),
    ("comment at the top", "# load the data\n", "python", "block"),
    ("comment later on", "x = 1\n# next\n", "python", "statement"),
    ("a slice is not a block", "y = x[1:", "python", "line"),
    ("a lambda is not a block", "nums.sort(key=lambda n:", "python", "line"),
    ("C# open brace", "static void Main() {\n", "csharp", "block"),
    ("C# after a statement", "int x = 1;\n", "csharp", "statement"),
    ("apostrophe in a // comment", "// don't (\nint x = 1;\n", "csharp", "statement"),
    ("Dart comment at the top", "// load the data\n", "dart", "block"),
]:
    check("scope: " + name, completion_scope(prefix, lang), want)
check("scope: between brackets it is always one line", completion_scope("def f():\n    print(", "python", ")\n"), "line")
check("brackets inside a docstring are ignored", open_brackets('"""it\'s ( [ {"""\n', "python"), 0)

# ── Joining to the current line ──────────────────────────────────────────
for name, prefix, raw, want in [
    ("half a word repeated", "im", "import math", "port math"),
    ("whole line repeated", "  import ", "import math", "math"),
    ("variable repeated", "total", "total = 0", " = 0"),
    ("attribute repeated", "name = s.st", "strip()", "rip()"),
    ("`in` is not the end of `i`", "for i", "in range(10):", " in range(10):"),
    ("missing space before `in`", "for name", "in names:", " in names:"),
    ("half-typed `in`", "for n i", "in nums:", "n nums:"),
    ("half-typed `if`", "i", "if x > 0:", "f x > 0:"),
    ("comprehension", "[f", "for f in files]", " for f in files]"),
    ("return needs a space", "    return", "total", " total"),
    ("no double space", "x = ", " 5", "5"),
    ("a name that starts like a keyword", "x = m", "in(a, b)", "in(a, b)"),
]:
    check("join: " + name, clean(prefix, raw), want)
check("join: C# foreach", clean("foreach (var n", "in nums)", lang="csharp"), " in nums)")

# ── Indentation ──────────────────────────────────────────────────────────
BODY = "total = 0\n    for n in nums:\n        total += n\n    return total"
check("indent: cursor already indented", clean("def f(nums):\n    ", BODY), BODY)
check("indent: cursor at column 0", clean("def f(nums):\n", "    " + BODY), "    " + BODY)
check("indent: answer written from column 0",
      clean("def f(nums):\n    ", "total = 0\nfor n in nums:\n    total += n\nreturn total"), BODY)
check("indent: same, from an empty line",
      clean("def f(nums):\n", "total = 0\nfor n in nums:\n    total += n\nreturn total"), "    " + BODY)
check("indent: header without a new line", clean("def f(nums):", "return sum(nums)"), "\n    return sum(nums)")
check("indent: header, answer on a new line", clean("def f(nums):", "\n    return sum(nums)"), "\n    return sum(nums)")
check("indent: stepping out of a loop is kept",
      clean("def f(nums):\n    t = 0\n    for n in nums:\n        ", "t += n\n    return t"), "t += n\n    return t")
check("indent: header needs a deeper body",
      clean("def f(nums):\n    for n in nums:\n        ", "if n > 0:\n    print(n)"),
      "if n > 0:\n            print(n)")
check("indent: else keeps its place",
      clean("def f(x):\n    if x:\n        ", "return 1\n    else:\n        return 2"),
      "return 1\n    else:\n        return 2")
check("indent: list items inside brackets",
      clean("nums = [\n    1,\n    ", "2,\n    3,\n]"), "2,\n    3,\n]")
check("indent: a mistake elsewhere does not matter",
      clean("x = = 1\ndef f(nums):\n    ", BODY), BODY)

# ── Repeated and unwanted lines ──────────────────────────────────────────
check("repeat: return None is allowed again",
      clean("def a():\n    return None\n\ndef b():\n    ", "return None"), "return None")
check("repeat: same line in the other branch",
      clean("for a in x:\n    if a:\n        count += 1\n    else:\n        ", "count += 1"), "count += 1")
check("repeat: copying the previous line", clean("x = 1\nprint(x)\n", "print(x)"), "")
check("repeat: copying the next line",
      clean("def f(a):\n    ", "b = a + 1\n    return b", suffix="\n    return b\n"), "b = a + 1")
check("repeat: copying three lines in a row",
      clean("def f():\n    a = 1\n    b = 2\n    c = 3\n    ", "d = 4\n    a = 1\n    b = 2\n    c = 3"), "d = 4")
check("repeat: a stuck model", clean("def f(x):\n    ", "x()\n    x()\n    x()\n    x()"), "x()\n    x()")
check("repeat: second train_test_split",
      clean("a, b = train_test_split(x)\n", "c, d = train_test_split(x, test_size=0.2)"), "")
check("imports: not in the middle of a script", clean("x = 1\n", "import os\ny = 2"), "y = 2")
check("imports: moved above their use",
      clean("# Load dataset\n", "iris = load_iris()\nfrom sklearn.datasets import load_iris"),
      "from sklearn.datasets import load_iris\niris = load_iris()")
check("one statement only", clean("x = 1\n", "y = 2\nz = 3"), "y = 2")
check("a statement over several lines", clean("x = 1\n", "y = max(\n    x,\n    2,\n)\nz = 3"), "y = max(\n    x,\n    2,\n)")
check("a whole loop is one statement",
      clean("nums = [1]\n", "for n in nums:\n    print(n)\nelse:\n    print()\nz = 3"),
      "for n in nums:\n    print(n)\nelse:\n    print()")
check("C# method chain stays whole",
      clean("int x = 1;\n", "var y = nums\n    .Where(n => n > x)\n    .ToList();\nint z = 3;", lang="csharp"),
      "var y = nums\n    .Where(n => n > x)\n    .ToList();")

# ── Cut-off answers, fences, brackets ────────────────────────────────────
check("cut off: unfinished last line dropped",
      clean("static int F() {\n    ", "int a = 1;\n    int b = Foo(a, ", lang="csharp", cut_off=True), "int a = 1;")
check("cut off: half a line is not shown", clean("x = ", "some_function(a, b", cut_off=True), "")
check("fence with text before it", clean("def f():\n    ", "Sure:\n```python\nreturn 1\n```\nDone"), "return 1")
check("closing bracket already there", clean("print(", "a + b)", suffix=")\n"), "a + b")
check("closing bracket still needed", clean("foo(", "bar(x)", suffix=")\n"), "bar(x)")
check("nothing useful", clean("x = 1", "\n\n"), "")

# ── Names that do not exist, and length ──────────────────────────────────
IMPORTS = ("from sklearn.pipeline import Pipeline\n"
           "from sklearn.preprocessing import StandardScaler\n"
           "from sklearn.ensemble import RandomForestClassifier\n")
PIPELINE = "pipeline = Pipeline([('scaler', StandardScaler()), ('clf', RandomForestClassifier())])"
USE = "\npipeline.fit(X, y)\ny_pred = pipeline.predict(X)"
COMMENT = "# make a machine learning model pipeline\n"
check("names: stops before data that does not exist (real case)", clean(COMMENT, IMPORTS + PIPELINE + USE), IMPORTS + PIPELINE)
check("names: a comment does not define X and y",
      clean("# X and y are the data\n", IMPORTS + PIPELINE + USE), IMPORTS + PIPELINE)
check("names: kept when the data is in the code",
      clean("def train(X, y):\n    ", "model = make(X)\n    model.fit(X, y)\n    return model", suffix="\n\ndef make(X): ...\n"),
      "model = make(X)\n    model.fit(X, y)\n    return model")
check("names: kept when the answer defines them",
      clean("def f(nums):\n    ", "for i, n in enumerate(nums):\n        try:\n            print(i, n)\n        except ValueError as e:\n            print(e)"),
      "for i, n in enumerate(nums):\n        try:\n            print(i, n)\n        except ValueError as e:\n            print(e)")
check("names: comprehension and lambda",
      clean("def f(nums):\n    ", "a = [k * 2 for k in nums]\n    return sorted(a, key=lambda v: -v)"),
      "a = [k * 2 for k in nums]\n    return sorted(a, key=lambda v: -v)")
check("names: inside a new function", clean("import math\n", "def area(r):\n    return math.pi * r * scale"), "def area(r):")
check("names: whole statement goes, not half", clean("def f(a):\n    ", "b = a\n    return g(\n        b,\n        missing,\n    )"), "b = a")
check("names: comment about removed code goes too", clean("# plan\n", "a = 1\n# now train\nmodel.fit(a)"), "a = 1")
check("names: unknown after `import *`", clean("from math import *\ndef f(x):\n    ", "y = sqrt(x)\n    return y"), "y = sqrt(x)\n    return y")
check("names: kept when they exist in the running program",
      clean_completion("import math\n", "", "model.fit(X, y)", "python", "copilot", "statement", variables="model: LogisticRegression\nX: ndarray shape (150, 4)\ny: ndarray shape (150,)"),
      "model.fit(X, y)")
check("length: at most four lines, imports not counted",
      clean("# numbers\n", "import math\na = 1\nb = 2\nc = 3\nd = 4\ne = math.pi"), "import math\na = 1\nb = 2\nc = 3\nd = 4")
check("length: a long function is cut to a whole part",
      clean("import math\n", "def f(a):\n    b = a\n    c = b\n    d = c\n    e = d\n    return e"), "def f(a):\n    b = a\n    c = b\n    d = c")
check("length: C# is cut where brackets are closed",
      clean("void F() {\n    ", "A();\n    if (x) {\n        B();\n    }\n    C();\n    D();", lang="csharp"), "A();\n    if (x) {\n        B();\n    }")
# The examples we show the model must follow our own rules.
for lang in LANGUAGES:
    for scope, examples in _MULTILINE_EXAMPLES[lang].items():
        for before, answer in examples:
            check(f"example is allowed: {lang}/{scope} {before[:20]!r}", clean_completion(before, "", answer, lang, "copilot", scope), answer)
    for before, answer in _LINE_EXAMPLES[lang]:
        check(f"example is allowed: {lang}/line {before[-15:]!r}", clean_completion(before, "", answer, lang, "coach", "line"), answer)
ml = build_messages("python", "copilot", "block", COMMENT, "")[0]["content"]
check("prompt: machine learning rules only when needed",
      ("split the data" in ml, "split the data" in build_messages("python", "copilot", "block", "x = 1\n", "")[0]["content"]), (True, False))

# ── Styles ───────────────────────────────────────────────────────────────
check("coach: one line only", clean("# count items\n", "n = len(x)\nprint(n)", mode="coach"), "n = len(x)")
check("coach: first line of a function is indented",
      clean("def f(nums):\n", "return sum(nums)", mode="coach"), "    return sum(nums)")
for name, prefix, raw, want in [
    ("built-in function", "x = le", "len(nums)", "n(nums)"),
    ("built-in method", "nums.", "sort()", "sort()"),
    ("imported standard module", "import math\ny = ", "math.sqrt(x)", "math.sqrt(x)"),
    ("name imported from the standard library", "from collections import Counter\nc = ", "Counter(x)", "Counter(x)"),
    ("arguments of a call", "print(", "x)", "x)"),
    ("library function is refused", "y = ", "np.array(x)", ""),
    ("own function is refused", "y = ", "solve(x)", ""),
    ("plain code is refused", "y = ", "x * 2 + 1", ""),
]:
    check("built-ins: " + name, clean(prefix, raw, mode="builtins"), want)

# ── Prompt ───────────────────────────────────────────────────────────────
for lang in LANGUAGES:
    for mode, scopes in (("coach", ["line"]), ("builtins", ["line"]), ("copilot", ["line", "statement", "block"])):
        for scope in scopes:
            messages = build_messages(lang, mode, scope, "PRE", "SUF", "be short")
            answers = [m["content"] for m in messages if m["role"] == "assistant"]
            ok = (
                all(f"Language: {lang}\n" in m["content"] for m in messages if m["role"] == "user")
                and "PRE" in messages[-1]["content"] and "SUF" in messages[-1]["content"]
                and "be short" in messages[0]["content"]
                and answers and (scope != "line" or not any("\n" in a for a in answers))
                and len(stop_sequences(scope, lang)) <= 4
            )
            check(f"prompt: {lang}/{mode}/{scope} examples fit the rule", bool(ok), True)
asked = build_messages("python", "coach", "line", "PRE", "SUF", variables="df: DataFrame, columns: a, b", avoid=["old one"])
check("prompt: running variables and seen answers are included",
      ["df: DataFrame" in asked[-1]["content"], "<SEEN>old one</SEEN>" in asked[-1]["content"], "<SEEN>" in asked[1]["content"]], [True, True, False])
check("context starts at a whole line", trim_context("first line\nsecond\nthird", 15), "second\nthird")

print()
failed = sum(1 for r in results if not r)
print(f"{len(results) - failed}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
