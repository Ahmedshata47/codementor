"""
Streaming guard that makes "never any code" enforceable at the wire level.

The system prompt asks the model not to write code; this filter is the second
line of defence: it removes fenced code blocks (``` ... ```) from the token
stream AS IT ARRIVES, so nothing that slips past the prompt ever reaches the
browser. Prose and inline function names in single backticks (`` `enumerate()` ``)
pass through untouched — naming built-ins is the whole point of the app.
"""

FENCE = "```"

# Shown in place of a stripped block so the answer still reads naturally and
# the user is reminded of the product's one rule.
PLACEHOLDER = (
    "\n\n*(CodeMentor removed a code block here — it never writes code. "
    "Ask it to explain the idea in words instead.)*\n\n"
)


class CodeFenceFilter:
    """Line-buffered streaming filter.

    Feed it token chunks with ``feed()`` and send whatever it returns to the
    client; call ``flush()`` once the upstream stream ends. Newlines force
    decisions, so a fence marker split across chunks (``` then ```) is still
    detected correctly.
    """

    def __init__(self) -> None:
        self._buf = ""          # text seen so far on the current (unterminated) line
        self._in_fence = False  # currently inside a ``` or ~~~ block
        self._fence_marker = FENCE

    def feed(self, text: str) -> str:
        """Consume a chunk of streamed text; return the part safe to emit now."""
        self._buf += text
        out = []
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            out.append(self._handle_line(line + "\n"))
        return "".join(out)

    def flush(self) -> str:
        """Decide what to do with the unterminated tail at end-of-stream."""
        tail, self._buf = self._buf, ""
        if self._in_fence:
            # Unterminated fence: everything still buffered belongs to it.
            self._in_fence = False
            return PLACEHOLDER
        if FENCE in tail:
            # Stream ended mid-fence-opener (e.g. "Here: ```py" with no newline).
            head, _, _rest = tail.partition(FENCE)
            return head + PLACEHOLDER
        if tail.lstrip().startswith("~~~"):
            return PLACEHOLDER
        return tail

    def _handle_line(self, line: str) -> str:
        # Support line-start tilde fences (~~~) as well as inline/line-start ``` fences.
        if not self._in_fence and line.lstrip().startswith("~~~"):
            self._in_fence = True
            self._fence_marker = "~~~"
            return ""
        if self._in_fence and self._fence_marker == "~~~":
            if line.lstrip().startswith("~~~"):
                self._in_fence = False
                self._fence_marker = FENCE
                return PLACEHOLDER
            return ""

        out: list[str] = []
        pos = 0
        while True:
            idx = line.find(FENCE, pos)
            if idx == -1:
                if not self._in_fence:
                    out.append(line[pos:])
                break
            if self._in_fence:
                self._in_fence = False
                out.append(PLACEHOLDER)
            else:
                out.append(line[pos:idx])
                self._in_fence = True
                self._fence_marker = FENCE
            pos = idx + len(FENCE)
        return "".join(out)
