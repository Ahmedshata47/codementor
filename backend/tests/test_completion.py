"""Unit tests for the inline completion logic (no network, no API key).

Run from the backend/ directory:  python tests/test_completion.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from completion import (  # noqa: E402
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
check("repeat: a stuck model", clean("def f():\n    ", "x()\n    x()\n    x()\n    x()"), "x()\n    x()")
check("repeat: second train_test_split",
      clean("a, b = train_test_split(x)\n", "c, d = train_test_split(x, test_size=0.2)"), "")
check("imports: not in the middle of a script", clean("x = 1\n", "import os\ny = 2"), "y = 2")
check("imports: moved above their use",
      clean("# Load dataset\n", "iris = load_iris()\nfrom sklearn.datasets import load_iris"),
      "from sklearn.datasets import load_iris\niris = load_iris()")
check("one statement only", clean("x = 1\n", "y = 2\nz = 3"), "y = 2")
check("a statement over several lines", clean("x = 1\n", "y = f(\n    x,\n)\nz = 3"), "y = f(\n    x,\n)")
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
check("context starts at a whole line", trim_context("first line\nsecond\nthird", 15), "second\nthird")

print()
failed = sum(1 for r in results if not r)
print(f"{len(results) - failed}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
