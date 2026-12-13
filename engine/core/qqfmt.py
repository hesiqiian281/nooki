"""把 Markdown 转成 QQ 里看得清的纯文本。

QQ 聊天框窄，Markdown 表格（| 和 ---）、**加粗**、# 标题、``` 围栏
发过去全是一堆符号，很难读。这里统一改写：

- 表格  ->  一行一条，长的拆成「· 行名 + 缩进的 列名：值」
- # 标题 -> 【标题】
- 粗体 / 行内代码 / 删除线 -> 去掉符号只留文字
- [文字](链接) -> 文字（链接）
- 列表 - / * -> ·

用法：from core import qqfmt; qqfmt.to_qq(markdown)
"""
from __future__ import annotations

import re

from .chat_presentation import _unfenced_code

_BOLD = re.compile(r"\*\*(.+?)\*\*", re.S)
_BOLD2 = re.compile(r"__(.+?)__", re.S)
_STRIKE = re.compile(r"~~(.+?)~~", re.S)
_ITALIC = re.compile(r"(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])")
_INLINE_CODE = re.compile(r"\`([^\`\n]+)\`")
_LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
_HEADING = re.compile(r"^\s{0,3}(#{1,6})\s*(.+?)\s*#*\s*$")
_HRULE = re.compile(r"^\s{0,3}([-*_])(?:\s*\1){2,}\s*$")
_FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,})(.*)$")
_CLOSE_FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,})[ \t]*$")
_TABLE_ROW = re.compile(r"^\s*\|.*\|\s*$")
_BULLET = re.compile(r"^(\s*)[-*+]\s+(.*)$")
_BR = re.compile(r"<br\s*/?>", re.I)
_SEP_CELL = re.compile(r"^:?-{2,}:?$")

# 一行放得下就单行，放不下就拆行（QQ 一行大概 25~30 个字）
_INLINE_LIMIT = 40

_EMPTY = {"", "-", "—", "/", "无"}


def _clean(s: str) -> str:
    s = _BR.sub(" / ", s or "")
    s = _LINK.sub(r"\1（\2）", s)
    s = _INLINE_CODE.sub(r"\1", s)
    s = _BOLD.sub(r"\1", s)
    s = _BOLD2.sub(r"\1", s)
    s = _STRIKE.sub(r"\1", s)
    s = _ITALIC.sub(r"\1", s)
    return re.sub(r"[ \t]{2,}", " ", s).strip()


def _cells(line: str) -> list:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def _is_sep(cells: list) -> bool:
    real = [c for c in cells if c]
    return bool(real) and all(_SEP_CELL.match(c) for c in real)


def _table_block(block: list) -> list:
    rows = [_cells(l) for l in block]
    rows = [r for r in rows if not _is_sep(r)]
    if not rows:
        return []
    header = [_clean(c) for c in rows[0]]
    out = []
    prev_label = None
    for raw in rows[1:]:
        cells = [_clean(c) for c in raw]
        width = max(len(cells), len(header))
        cells += [""] * (width - len(cells))
        header_p = header + [""] * (width - len(header))
        label = cells[0] if cells else ""
        pairs = [(header_p[i], cells[i]) for i in range(1, width) if cells[i] not in _EMPTY]
        one = "｜".join((f"{h}：{v}" if h else v) for h, v in pairs)
        line = f"{label}｜{one}" if label and one else (label or one)
        if not line:
            continue
        if label and label == prev_label:
            line = line[len(label) + 1:] if line.startswith(label + "｜") else line
        if len(line) <= _INLINE_LIMIT:
            out.append("· " + line)
        else:
            out.append("· " + (label or "—"))
            for h, v in pairs:
                out.append("　　" + (f"{h}：" if h else "") + v)
        prev_label = label or prev_label
    return out


def _plain_to_qq(text: str) -> str:
    """Markdown -> QQ 友好的纯文本。已经是纯文本时基本原样返回。"""
    if not text:
        return ""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out, i = [], 0
    while i < len(lines):
        line = lines[i]
        if _TABLE_ROW.match(line):
            block = []
            while i < len(lines) and (_TABLE_ROW.match(lines[i]) or not lines[i].strip()):
                if lines[i].strip():
                    block.append(lines[i])
                i += 1
            out.extend(_table_block(block))
            continue
        if _HRULE.match(line):
            i += 1
            continue
        m = _HEADING.match(line)
        if m:
            out.append("【" + _clean(m.group(2)) + "】")
            i += 1
            continue
        m = _BULLET.match(line)
        if m:
            out.append(m.group(1) + "· " + _clean(m.group(2)))
            i += 1
            continue
        out.append(_clean(line))
        i += 1

    text = "\n".join(out)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _format_code(text: str, *, plain: bool) -> str:
    """QQ text has no Markdown renderer. Remove only actual fence delimiters.

    Protected code is literal: indentation, operators, strings and blank lines
    must survive even when the surrounding prose uses the plain formatter.
    """
    if not text:
        return ""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").splitlines(True)
    result, prose, code, fence = [], [], [], ""

    def flush_prose():
        if not prose:
            return
        raw = "".join(prose)
        if plain:
            cleaned = _plain_to_qq(raw)
            # Retain boundary newlines; never join prose into code on one line.
            result.append(("\n" if raw.startswith("\n") else "") + cleaned
                          + ("\n" if raw.endswith("\n") and cleaned else ""))
        else:
            result.append(raw)
        prose.clear()

    for line in lines:
        value = line.rstrip("\n")
        if fence:
            closing = _CLOSE_FENCE.fullmatch(value)
            if closing and closing[1][0] == fence[0] and len(closing[1]) >= len(fence):
                result.append("".join(code))
                code, fence = [], ""
            else:
                code.append(line)
        else:
            opening = _FENCE.fullmatch(value)
            if opening and not (opening[1][0] == "`" and "`" in opening[2]):
                flush_prose()
                fence = opening[1]
            else:
                prose.append(line)
    if fence:
        result.append("".join(code))
    flush_prose()
    return "".join(result)


def _has_inline_fence(text: str) -> bool:
    """Ambiguous fence placement is not permission to clean or repair code."""
    fence = ''
    for line in (text or '').splitlines():
        if fence:
            close = _CLOSE_FENCE.fullmatch(line)
            if close and close[1][0] == fence[0] and len(close[1]) >= len(fence):
                fence = ''
            continue
        opening = _FENCE.fullmatch(line)
        if opening and not re.search(r'`{3,}|~{3,}', opening[2]):
            fence = opening[1]
        elif re.search(r'`{3,}|~{3,}', line):
            return True
    return False


def code_to_qq(text: str) -> str:
    """Keep non-code prose unchanged when QQ_PLAIN_FORMAT is disabled."""
    if _has_inline_fence(text):
        return text
    return _format_code(text, plain=False)


def to_qq(text: str) -> str:
    if _has_inline_fence(text):
        return text
    if not any(_FENCE.fullmatch(line) for line in (text or "").splitlines()):
        # Reuse the existing conservative splitter guard for legacy unfenced
        # examples. Preserve the entire reply rather than guessing code ranges.
        if _unfenced_code(text or ""):
            return text
        return _plain_to_qq(text)
    return _format_code(text, plain=True)
