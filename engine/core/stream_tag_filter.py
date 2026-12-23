"""Streaming hidden-tag anti-flicker filter for desktop SSE chat deltas.

Prevents internal protocol markers such as:
- ``<agent_task>{...}</agent_task>``
- ``<desktop_reminder>{...}</desktop_reminder>``
- ``[表情: ...]`` / ``[语音: ...]`` / ``[提醒: ...]`` / ``[记忆: ...]`` / ``[SPLIT]``

from briefly flickering in the UI while incremental SSE chunks arrive, while:
1. Emitting normal prose immediately with zero extra buffering latency;
2. Preserving literal markers inside fenced code blocks (`` ```...``` ``);
3. Immediately releasing non-matching ``<`` or ``[`` prose (e.g. ``x < 5``, ``arr[0]``).
"""
from __future__ import annotations

_XML_TAGS: tuple[tuple[str, str], ...] = (
    ("<agent_task>", "</agent_task>"),
    ("<desktop_reminder>", "</desktop_reminder>"),
    ("<web_search>", "</web_search>"),
)

_BRACKET_PREFIXES: tuple[str, ...] = (
    "[表情:",
    "[表情：",
    "[语音:",
    "[语音：",
    "[提醒:",
    "[提醒：",
    "[记忆:",
    "[记忆：",
    "[emotion:",
    "[sticker:",
    "[split]",
)

_MAX_BRACKET_TAG_LEN = 120


def _could_match_any(buf_lower: str, targets: tuple[str, ...]) -> bool:
    return any(t.startswith(buf_lower) for t in targets)


def _exact_xml_close(buf_lower: str) -> str | None:
    for open_tag, close_tag in _XML_TAGS:
        if buf_lower == open_tag:
            return close_tag
    return None


def _matched_bracket_prefix(buf_lower: str) -> str | None:
    for pref in _BRACKET_PREFIXES:
        if buf_lower.startswith(pref):
            return pref
    return None


class StreamTagFilter:
    """Incremental chunk filter that suppresses hidden control tags outside code fences."""

    def __init__(self) -> None:
        self._in_code_fence: bool = False
        self._tick_buf: str = ""
        self._state: str = "normal"  # normal | maybe_xml | in_xml | maybe_bracket | in_bracket
        self._buf: str = ""
        self._xml_close: str = ""
        self._xml_tail: str = ""
        self._xml_open_targets: tuple[str, ...] = tuple(op for op, _ in _XML_TAGS)

    def feed(self, chunk: str) -> str:
        """Consume one incremental delta chunk and return only safe user-visible text."""
        if not chunk:
            return ""
        out: list[str] = []
        for ch in chunk:
            if self._state == "in_xml":
                self._xml_tail += ch
                low = self._xml_tail.lower()
                if low.endswith(self._xml_close):
                    self._state = "normal"
                    self._xml_close = ""
                    self._xml_tail = ""
                elif len(self._xml_tail) > len(self._xml_close) * 4:
                    self._xml_tail = self._xml_tail[-len(self._xml_close):]
                continue

            if self._state == "in_bracket":
                self._buf += ch
                if ch == "]":
                    # Complete hidden bracket marker — drop silently.
                    self._state = "normal"
                    self._buf = ""
                elif ch == "\n" or len(self._buf) > _MAX_BRACKET_TAG_LEN:
                    # Unclosed or malformed bracket — release as normal text.
                    out.append(self._buf)
                    self._state = "normal"
                    self._buf = ""
                continue

            if self._state == "maybe_xml":
                self._buf += ch
                low = self._buf.lower()
                close_tag = _exact_xml_close(low)
                if close_tag is not None:
                    self._state = "in_xml"
                    self._xml_close = close_tag
                    self._xml_tail = ""
                    self._buf = ""
                    continue
                if _could_match_any(low, self._xml_open_targets):
                    continue
                # Diverged from all known XML control tags: release buffered prefix except current char,
                # then re-evaluate current char in normal mode (in case ch itself starts a tag or fence).
                released = self._buf[:-1]
                self._buf = ""
                self._state = "normal"
                out.append(released)
                # fall through to normal handling for `ch`

            elif self._state == "maybe_bracket":
                self._buf += ch
                low = self._buf.lower()
                pref = _matched_bracket_prefix(low)
                if pref is not None:
                    if pref.endswith("]"):
                        # Exact self-contained token like [SPLIT]
                        self._state = "normal"
                        self._buf = ""
                    else:
                        self._state = "in_bracket"
                    continue
                if _could_match_any(low, _BRACKET_PREFIXES):
                    continue
                released = self._buf[:-1]
                self._buf = ""
                self._state = "normal"
                out.append(released)
                # fall through to normal handling for `ch`

            # Normal mode: track ``` code fences first so literal tags in code stay intact.
            if ch == "`":
                self._tick_buf += ch
                if len(self._tick_buf) == 3:
                    self._in_code_fence = not self._in_code_fence
                    out.append(self._tick_buf)
                    self._tick_buf = ""
                continue
            if self._tick_buf:
                out.append(self._tick_buf)
                self._tick_buf = ""

            if not self._in_code_fence:
                if ch == "<":
                    self._state = "maybe_xml"
                    self._buf = ch
                    continue
                if ch == "[":
                    self._state = "maybe_bracket"
                    self._buf = ch
                    continue

            out.append(ch)
        return "".join(out)

    def flush(self) -> str:
        """Flush any benign trailing buffer at end-of-stream (suppressing incomplete hidden tags)."""
        out: list[str] = []
        if self._tick_buf:
            out.append(self._tick_buf)
            self._tick_buf = ""
        if self._state in ("maybe_xml", "maybe_bracket"):
            # Incomplete single '<' or '[' or partial text that never became a full tag -> release safely.
            out.append(self._buf)
        # in_xml / in_bracket -> active hidden control tag, suppress cleanly.
        self._buf = ""
        self._xml_tail = ""
        self._xml_close = ""
        self._state = "normal"
        return "".join(out)
