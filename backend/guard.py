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
        self._fence_inline_close = False  # one-line/midline fence: close on next marker

    def feed(self, text: str) -> str:
        """Consume a chunk of streamed text; return the part safe to emit now."""
        self._buf += text
        out = []
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            out.append(self._handle_line(line + "\n"))
        # Flush a safe prefix early so streaming stays incremental, but keep
        # a small tail to handle fence markers split across chunk boundaries.
        safe_len = len(self._buf) - 2
        if safe_len > 0:
            if not self._in_fence and FENCE not in self._buf and "~~~" not in self._buf:
                out.append(self._buf[:safe_len])
                self._buf = self._buf[safe_len:]
        return "".join(out)

    def flush(self) -> str:
        """Decide what to do with the unterminated tail at end-of-stream."""
        tail, self._buf = self._buf, ""
        if self._in_fence:
            # Unterminated fence: everything still buffered belongs to it.
            self._in_fence = False
            return PLACEHOLDER
        for marker in (FENCE, "~~~"):
            if marker in tail:
                # Stream ended mid-fence-opener (e.g. "Here: ```py" with no newline).
                head, _, _rest = tail.partition(marker)
                return head + PLACEHOLDER
            if tail.lstrip().startswith(marker):
                return PLACEHOLDER
        return tail

    def _handle_line(self, line: str) -> str:
        out: list[str] = []
        pos = 0
        while True:
            if self._in_fence:
                marker = self._fence_marker
                idx = line.find(marker, pos)
                if idx == -1:
                    return "".join(out)
                rest = line[idx + len(marker):]
                if self._fence_inline_close:
                    # One-line / mid-line fence: first next marker closes it.
                    self._in_fence = False
                    self._fence_inline_close = False
                    self._fence_marker = FENCE
                    out.append(PLACEHOLDER)
                    pos = idx + len(marker)
                    continue
                # Block fence: close only on a standalone fence line.
                if rest.strip() not in ("",):
                    pos = idx + len(marker)
                    continue
                self._in_fence = False
                self._fence_marker = FENCE
                out.append(PLACEHOLDER)
                return "".join(out)

            idxs = [(line.find(FENCE, pos), FENCE), (line.find("~~~", pos), "~~~")]
            idxs = [(i, m) for i, m in idxs if i != -1]
            if not idxs:
                out.append(line[pos:])
                return "".join(out)
            idx, marker = min(idxs, key=lambda x: (x[0], 0 if x[1] == FENCE else 1))
            out.append(line[pos:idx])
            # Standalone opener like ```python or ~~~: wait for a closing fence line.
            if line[:idx].strip() == "":
                self._in_fence = True
                self._fence_marker = marker
                self._fence_inline_close = False
                return "".join(out)
            # Mid-line / one-line fence: scan for a same-line close.
            close_idx = line.find(marker, idx + len(marker))
            if close_idx != -1:
                # one-line fence: drop content until closing marker, keep trailing prose
                after = close_idx + len(marker)
                self._in_fence = False
                self._fence_marker = FENCE
                self._fence_inline_close = False
                out.append(PLACEHOLDER)
                pos = after
                continue
            # No close on this line: treat as block fence until a standalone close line.
            self._in_fence = True
            self._fence_marker = marker
            self._fence_inline_close = False
            return "".join(out)
        return "".join(out)
