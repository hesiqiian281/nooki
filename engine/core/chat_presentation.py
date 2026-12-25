"""Bounded presentation of one reply; no generation, sending or extra turns."""
import json
import re

PARAGRAPH_SPLIT_MAX_CHARS = 600
SENTENCE_SPLIT_MAX_CHARS = 280


def is_structured(text: str) -> bool:
    value = str(text or "")
    return bool(re.search(r"```|~~~|https?://|www\.|[\r]|\[CQ:", value)
                or re.search(r"(?m)^\s*(?:[-*+•·]\s|\d+[.)、]\s*|[#>|])", value)
                or _unfenced_code(value))


def _unfenced_code(value: str) -> bool:
    """Protect plain-text examples without parsing or executing user code."""
    lines = value.splitlines()
    if len(lines) < 2:
        return False
    syntax = re.compile(r"^\s*(?:>>>|\.\.\.\s|(?:async\s+)?def\s+\w+|class\s+\w+|"
                        r"(?:from\s+[\w.]+\s+import|import\s+[\w.]+)|"
                        r"(?:if|elif|for|while|with|try|except)\b.*:\s*$|"
                        r"(?:const|let|var)\s+\w+|\w+(?:\[[^\]]+\]|\.\w+)*\s*(?:=(?!=)|\+=|-=)|"
                        r"(?:print|console\.log)\s*\(|(?:return|raise)\s+)")
    return any(syntax.search(line) for line in lines)


def paragraph_messages(text: str, *, mode: str = "companion") -> list[str]:
    """Honor explicit short chat paragraphs, never invent sentence boundaries.

    Keep structured/work output whole. Joining the returned pieces with a blank
    line always reproduces the original trimmed text, including the merged tail.
    """
    value = str(text or "").strip()
    if not value:
        return []
    if mode not in {"companion", "hybrid"} or len(value) > PARAGRAPH_SPLIT_MAX_CHARS:
        return [value]
    if is_structured(value):
        return [value]
    pieces = value.split("\n\n")
    if len(pieces) < 2 or any(not p or p != p.strip() or len(p) < 3 for p in pieces):
        return [value]
    return pieces[:2] + ["\n\n".join(pieces[2:])] if len(pieces) > 3 else pieces


def history_parts(text: str, style) -> list[str]:
    """A bounded string fits legacy metadata; the content remains canonical."""
    if type(style) is str and style == "paragraph-v1":
        return paragraph_messages(text)
    if type(style) is str and style == "chat-v2":
        return desktop_messages(text)
    return [str(text or "").strip()] if str(text or "").strip() else []


def desktop_messages(text: str, *, mode: str = "companion") -> list[str]:
    """Keep every original character; protect work/code and avoid comma chopping."""
    value = str(text or "").strip()
    paragraphs = paragraph_messages(value, mode=mode)
    if len(paragraphs) != 1 or mode not in {"companion", "hybrid"}:
        return paragraphs
    # If a 3+ paragraph chat reply only stayed unsplit because of a trailing standalone URL
    # (e.g. user explicitly requested a source link), still split the leading chat paragraphs
    # while keeping the URL intact and preserving exact "\n\n" round-trip.
    if len(value) <= PARAGRAPH_SPLIT_MAX_CHARS and "\n\n" in value:
        pieces = value.split("\n\n")
        if (
            len(pieces) >= 3
            and all(p and p == p.strip() and len(p) >= 3 for p in pieces)
            and re.fullmatch(r"https?://\S+", pieces[-1])
            and not is_structured("\n\n".join(pieces[:-1]))
        ):
            head = pieces[:-1]
            if len(head) == 2:
                return [head[0], head[1], pieces[-1]]
            return [head[0], "\n\n".join(head[1:]), pieces[-1]]
    if not 32 <= len(value) <= SENTENCE_SPLIT_MAX_CHARS or "\n" in value or is_structured(value):
        return paragraphs
    sentences = re.findall(r'.+?[。！？!?]+[”’」』）)]*|.+$', value)
    parts, current = [], ""
    for sentence in sentences:
        if current and len(current) >= 18 and len(parts) < 2:
            parts.append(current)
            current = ""
        current += sentence
    if current:
        parts.append(current)
    return parts if len(parts) > 1 and "".join(parts) == value else paragraphs


def user_batch(text: str, parts, *, image_count=None, file_count=None) -> list:
    if not isinstance(parts, list) or not 2 <= len(parts) <= 8:
        raise ValueError("攒批消息必须为 2–8 条纯文本")
    if all(type(p) is dict for p in parts):
        seen = {'images': [], 'files': []}
        for part in parts:
            if (set(part) != {'text', 'images', 'files'} or type(part['text']) is not str
                    or part['text'] != part['text'].strip()):
                raise ValueError('攒批原文格式无效')
            for name in seen:
                values = part[name]
                if (type(values) is not list or len(values) > 8
                        or any(type(n) is not int or not 0 <= n < 8 for n in values)):
                    raise ValueError('攒批附件边界无效')
                seen[name].extend(values)
            if not part['text'] and not part['images'] and not part['files']:
                raise ValueError('攒批中不能有空消息')
        for name, count in (('images', image_count), ('files', file_count)):
            values = seen[name]
            expected = len(values) if count is None else count
            if type(expected) is not int or sorted(values) != list(range(expected)):
                raise ValueError('攒批附件边界与本批不符')
        if len(text) > 4000 or '\n\n'.join(p['text'] for p in parts if p['text']) != text:
            raise ValueError('攒批内容与原文不符或超过 4000 字符')
        return [dict(text=p['text'], images=p['images'][:], files=p['files'][:]) for p in parts]
    if any(type(p) is not str or not p or p != p.strip() for p in parts):
        raise ValueError("攒批原文格式无效")
    if len(text) > 4000 or "\n\n".join(parts) != text:
        raise ValueError("攒批内容与原文不符或超过 4000 字符")
    return parts[:]


def batch_style(parts: list[str]) -> str:
    if parts and type(parts[0]) is dict:
        return 'v3:' + json.dumps([dict(length=len(p['text']), images=p['images'], files=p['files'])
                                  for p in parts], separators=(',', ':'))
    return ",".join(str(len(p)) for p in parts)


def batch_history(text: str, style) -> list[str]:
    if type(style) is str and style.startswith('v3:') and len(style) <= 2048:
        try:
            sizes = json.loads(style[3:])
            if type(sizes) is not list or not 2 <= len(sizes) <= 8:
                return []
            parts, offset, taken = [], 0, 0
            for item in sizes:
                if (type(item) is not dict or set(item) != {'length', 'images', 'files'}
                        or type(item['length']) is not int or not 0 <= item['length'] <= 4000):
                    return []
                size = item['length']
                if size:
                    start = offset + (2 if taken else 0)
                    value = text[start:start + size]
                    offset = start + size
                    taken += 1
                else:
                    value = ''
                parts.append(dict(text=value, images=item['images'], files=item['files']))
            if not taken and (text == '（发来图片）' or re.fullmatch(r'（发送了 [1-8] 个附件）', text)):
                return user_batch('', parts)
            return user_batch(text, parts)
        except (ValueError, TypeError, KeyError, RecursionError):
            return []
    if type(style) is not str or not re.fullmatch(r"[1-9][0-9]{0,3}(?:,[1-9][0-9]{0,3}){1,7}", style):
        return []
    parts, offset = [], 0
    for size in map(int, style.split(",")):
        parts.append(text[offset:offset + size])
        offset += size + 2
    try:
        return user_batch(text, parts)
    except ValueError:
        return []
