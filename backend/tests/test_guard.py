"""Unit tests for the streaming code-fence filter.

Run from the backend/ directory:  python tests/test_guard.py
"""
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from guard import CodeFenceFilter  # noqa: E402


def run(chunks, chunk_size=None):
    """Feed chunks through one filter (optionally re-split into tiny chunks)."""
    f = CodeFenceFilter()
    out = []
    if chunk_size:
        big = "".join(chunks)
        chunks = [big[i:i + chunk_size] for i in range(0, len(big), chunk_size)]
    for c in chunks:
        out.append(f.feed(c))
    out.append(f.flush())
    return "".join(out)


def check(name, got, want_contains=(), want_absent=(), exact=None):
    ok = True
    if exact is not None and got != exact:
        ok = False
    for s in want_contains:
        if s not in got:
            ok = False
    for s in want_absent:
        if s in got:
            ok = False
    print(("PASS " if ok else "FAIL ") + name)
    if not ok:
        print("  got: " + repr(got))
    return ok


results = []

# 1. Plain prose passes through untouched
results.append(check(
    "plain prose",
    run(["Hello! Use `sorted()` with a `key=` function."]),
    exact="Hello! Use `sorted()` with a `key=` function.",
))

# 2. Fenced block stripped, placeholder injected, prose kept
text = "Before\n\n```python\nprint('secret')\nx = 1\n```\n\nAfter"
results.append(check(
    "fenced block stripped",
    run([text]),
    want_contains=["Before", "After", "removed a code block"],
    want_absent=["print", "```", "x = 1"],
))

# 3. Unterminated fence at end of stream
results.append(check(
    "unterminated fence",
    run(["Look:\n```js\nconsole.log('leak')"]),
    want_contains=["Look:", "removed a code block"],
    want_absent=["console", "```"],
))

# 4. Fence marker split across tiny chunks (worst-case token boundaries)
results.append(check(
    "split across chunks",
    run([text], chunk_size=3),
    want_contains=["Before", "After", "removed a code block"],
    want_absent=["print", "```"],
))

# 5. Random chunking, 50 trials
random.seed(7)
ok = True
for _ in range(50):
    size = random.randint(1, 9)
    g = run([text], chunk_size=size)
    if "print" in g or "```" in g or "removed a code block" not in g:
        ok = False
results.append(check("random chunking x50", "ok" if ok else "bad", exact="ok"))

# 6. Inline code with single backticks is preserved
results.append(check(
    "inline backticks kept",
    run(["Try `enumerate()` and `dict.get(key, default)` here.\n"]),
    want_contains=["`enumerate()`", "`dict.get(key, default)`"],
    want_absent=["removed"],
))

# 7. Mid-line opener ("Here: ```py") still triggers the fence
results.append(check(
    "mid-line opener",
    run(["Here: ```py\nleak()\n```\ndone\n"]),
    want_contains=["Here:", "removed a code block", "done"],
    want_absent=["leak"],
))

# 8. One-line fenced snippet collapses to the placeholder AND preserves trailing prose
results.append(check(
    "one-line fence",
    run(["Use this: ```print(1)``` ok?\n"]),
    want_contains=["Use this:", "removed a code block", "ok?"],
    want_absent=["print(1)"],
))

# 9. Trailing prose without a final newline is flushed
results.append(check(
    "flush tail",
    run(["Step one:\n- ask questions", " and listen"]),
    exact="Step one:\n- ask questions and listen",
))

# 10. Reasoning-style stream with a drafted code block is filtered too
results.append(check(
    "thinking filtered",
    run(["I could solve it with:\n```py\nnums[::-1]\n```\nbut I must describe it instead."]),
    want_contains=["removed a code block", "describe it instead"],
    want_absent=["nums[::-1]"],
))

# 11. Tilde-fenced blocks (~~~) are stripped too
results.append(check(
    "tilde fence stripped",
    run(["Before\n~~~python\nprint('secret')\n~~~\nAfter\n"]),
    want_contains=["Before", "removed a code block", "After"],
    want_absent=["print", "secret", "~~~"],
))

# 12. Multiple one-line fences on the same line both collapse cleanly
results.append(check(
    "multiple one-line fences",
    run(["A ```x=1``` middle ```y=2``` end\n"]),
    want_contains=["A ", "middle", "end", "removed a code block"],
    want_absent=["x=1", "y=2"],
))

# 13. Fence body containing marker text must not leak (regression)
results.append(check(
    "marker inside fenced block",
    run(["```python\ns = \"```\"\nprint('LEAK')\n```\n"]),
    want_contains=["removed a code block"],
    want_absent=["print", "LEAK"],
))

# 14. Mid-line tilde opener is filtered
results.append(check(
    "mid-line tilde opener",
    run(["Here: ~~~py\nprint('LEAK')\n~~~\ndone\n"]),
    want_contains=["Here:", "removed a code block", "done"],
    want_absent=["print", "LEAK"],
))

# 15. The result must not depend on how the text is split into chunks, and the
#     text after a one-line fence must survive (regression)
for name, text in [
    ("mid-sentence", "Use this: ```print(1)``` ok?\nStep two: edge cases.\nStep three: test it.\n"),
    ("start of line", "```sorted(x)``` returns a new list.\nNow the explanation.\n"),
    ("no final newline", "Look: ```a=1``` and ```b=2``` then `len()` at the end"),
    ("long markers", "Before\n````md\n```py\nLEAK\n```\n````\nAfter\n"),
    ("closed at the end of a code line", "Before\n```py\nLEAK=1```\nAfter\n"),
]:
    whole = run([text])
    same = all(run([text], chunk_size=n) == whole for n in range(1, 40))
    results.append(check(f"same for every chunk size: {name}", "ok" if same else "differs", exact="ok"))
    results.append(check(f"no code, no lost text: {name}", whole,
                         want_contains=["removed a code block", text.rstrip().split("\n")[-1].split("``` ")[-1]],
                         want_absent=["```", "LEAK", "print(1)", "sorted(x)", "a=1", "b=2"]))

print()
failed = sum(1 for r in results if not r)
print(f"{len(results) - failed}/{len(results)} tests passed")
sys.exit(1 if failed else 0)
