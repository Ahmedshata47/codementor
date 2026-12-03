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
        self._in_fence = False  # currently inside a ``` block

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
            return PLACEHOLDER
        if FENCE in tail:
            # Stream ended mid-fence-opener (e.g. "Here: ```py" with no newline).
            head, _, _rest = tail.partition(FENCE)
            return head + PLACEHOLDER
        return tail

    def _handle_line(self, line: str) -> str:
        idx = line.find(FENCE)
        if idx == -1:
            return "" if self._in_fence else line
        before, rest = line[:idx], line[idx + len(FENCE):]
        if self._in_fence:
            self._in_fence = False
            again = rest.find(FENCE)  # one-liner like ```x``` → re-open
            if again != -1:
                self._in_fence = True
                return PLACEHOLDER + rest[:again]
            return PLACEHOLDER + rest
        self._in_fence = True
        return before  # language tag and everything after is inside the block
