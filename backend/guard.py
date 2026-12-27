"""
Streaming guard that keeps fenced code blocks out of the coach's answers.

The system prompt asks the model not to write code; this filter is the second
line of defence: it removes fenced code blocks (``` ... ``` or ~~~ ... ~~~)
from the token stream AS IT ARRIVES. Prose and inline function names in single
backticks (`` `enumerate()` ``) pass through untouched — naming built-ins is
the whole point of the app.

What it does NOT catch: code written without a fence (plain indented lines).
Only the system prompt covers that case, because guessing which plain lines are
code would also delete good teaching text.
"""

import re

# Shown in place of a stripped block so the answer still reads naturally and
# the user is reminded of the product's one rule.
PLACEHOLDER = (
    "\n\n*(CodeMentor removed a code block here — it never writes code. "
    "Ask it to explain the idea in words instead.)*\n\n"
)

_MARKER_RE = re.compile(r"`{3,}|~{3,}")


class CodeFenceFilter:
    """Line-buffered streaming filter.

    Feed it token chunks with ``feed()`` and send whatever it returns to the
    client; call ``flush()`` once the upstream stream ends. Once a line contains
    a fence marker, nothing more of that line is emitted until it is complete,
    so the result is the same however the text is split into chunks.
    """

    def __init__(self) -> None:
        self._buf = ""    # text seen so far on the current (unterminated) line
        self._fence = ""  # the marker that opened the current block, or ""

    def feed(self, text: str) -> str:
        """Consume a chunk of streamed text; return the part safe to emit now."""
        self._buf += text
        out = []
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            out.append(self._handle_line(line + "\n"))
        if not self._fence and not _MARKER_RE.search(self._buf):
            # Emit early so streaming stays smooth, but hold back trailing
            # marker characters: the rest of a fence may be in the next chunk.
            safe_len = len(self._buf.rstrip("`~"))
            out.append(self._buf[:safe_len])
            self._buf = self._buf[safe_len:]
        return "".join(out)

    def flush(self) -> str:
        """Decide what to do with the unterminated tail at end-of-stream."""
        tail, self._buf = self._buf, ""
        if self._fence:
            self._fence = ""
            return PLACEHOLDER
        out = self._handle_line(tail)
        if self._fence:  # the stream ended right after an opening fence
            self._fence = ""
            out += PLACEHOLDER
        return out

    def _handle_line(self, line: str) -> str:
        if self._fence:
            if self._closes_block(line):
                self._fence = ""
                return PLACEHOLDER
            return ""

        out = []
        pos = 0
        while True:
            opener = _MARKER_RE.search(line, pos)
            if not opener:
                out.append(line[pos:])
                return "".join(out)
            out.append(line[pos:opener.start()])
            closer = self._same_line_closer(line, opener)
            if closer is None:
                # No close on this line: everything up to the closing line is code.
                self._fence = opener.group()
                return "".join(out)
            out.append(PLACEHOLDER)
            pos = closer.end()

    def _closes_block(self, line: str) -> bool:
        """True if the line ends with a marker at least as long as the opener."""
        text = line.rstrip()
        mark = self._fence[0]
        return len(text) - len(text.rstrip(mark)) >= len(self._fence)

    @staticmethod
    def _same_line_closer(line: str, opener):
        for found in _MARKER_RE.finditer(line, opener.end()):
            if found.group()[0] == opener.group()[0] and len(found.group()) >= len(opener.group()):
                return found
        return None
