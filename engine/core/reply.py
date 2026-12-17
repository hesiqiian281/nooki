"""解析模型回复里的「动作标记」。

约定（写进系统提示，模型自己决定发不发）：
    [表情: happy]    -> 发一张该标签的表情包
    [语音: 说点什么]  -> 用语音念这段文字
    [记住: 事实]     -> 存进长期记忆（下次聊天还能想起来）
    [提醒: 明早7:20 上早课] -> 登记一条定时提醒
    <好感变化:+1>    -> 关系数值（好感/信任/心情）

括号**方括号和尖括号都认**：`[表情: happy]` 和 `<好感变化:+1>` 一个待遇。
为什么要这样：很多人设（包括我们自己在用的那套）本来就在用尖括号演数值，
统一之后「演」出来的东西就能直接变成真的存下来，不用改人设。

标记从哪来：**由功能注册表决定**，不再硬编码在这里。
功能自己声明 markers={"标记词": "动作类型"}，这里拼成一条解析正则。
加新标记不用回来改这个文件。

标记会从正文里剥掉，避免用户看到方括号/尖括号。
"""
import re

from . import feature

_MARK_CACHE: tuple = (None, (None, None))
_DISPLAY_ONLY_MARKERS = (
    "表情", "表情包", "语音", "记住", "更正", "提醒", "承诺", "重要",
    "好感变化", "信任变化", "心情变化", "激动变化",
)
# 上游视觉模型 / OpenAI 兼容网关偶发把 data:image 转存成通用占位名并在正文里吐出
# `1. file.jpg\n2. file.jpg` 这类编号图片引用伪影；仅在代码块之外精准剔除。
_GENERIC_VISION_FILE = (
    r"(?:file|image|img|photo|pic|picture|attachment|upload|screenshot)"
    r"(?:[_-]?\d+)?\.(?:jpe?g|png|webp|gif|bmp)"
)
_VISION_FILE_CITE_RX = re.compile(
    r"(?:(?<=[^\s\n])|\n|^)[ \t]*(?:1\.\s*"
    + _GENERIC_VISION_FILE
    + r"(?:[ \t]*\n[ \t]*\d+\.\s*"
    + _GENERIC_VISION_FILE
    + r")*)",
    re.IGNORECASE,
)


def _compile_patterns(words):
    if not words:
        return (None, None)
    # 长的优先，免得「表情包」被「表情」截胡
    alt = "|".join(re.escape(word) for word in sorted(words, key=len, reverse=True))
    sq = re.compile(r"[\[【]\s*(" + alt + r")\s*[:：]\s*([^\]】]*?)\s*[\]】]")
    # 尖括号：人设演数值常用 <好感变化:+1>
    an = re.compile(r"[<＜]\s*(" + alt + r")\s*[:：]\s*([^<>＜＞]*?)\s*[>＞]")
    return (sq, an)


def _compiled():
    """按注册表里的标记词拼**两条**正则（缓存，注册表变了自动重建）。

    为什么是两条而不是一条「括号都认」的正则：方括号里的参数可能含 `>`，
    典型就是 `[更正: 美式 => 他改喝拿铁了]` —— 一条通吃的正则会拿那个 `>` 当右括号，
    把参数截断（踩过：更正功能直接失效）。所以方括号和尖括号各扫各的。
    """
    global _MARK_CACHE
    kinds = feature.marker_kinds()
    key = tuple(sorted(kinds.items()))
    if _MARK_CACHE[0] != key:
        pair = _compile_patterns(kinds)
        _MARK_CACHE = (key, pair)
    return _MARK_CACHE[1]


def _protected_ranges(text: str) -> list[tuple[int, int]]:
    """Protect fenced/inline code blocks and complete JSON payloads from marker stripping."""
    from .r28_sticker_protocol import _code_ranges

    if len(text) <= 60000 and text.lstrip().startswith(("{", "[")):
        import json

        try:
            if type(json.loads(text)) in (dict, list):
                return [(0, len(text))]
        except (ValueError, TypeError, RecursionError):
            pass
    return _code_ranges(text)


def _matches(rx, text: str) -> list:
    if rx is None:
        return []
    spans = _protected_ranges(text)
    return [
        m for m in rx.finditer(text)
        if not any(a < m.end() and m.start() < b for a, b in spans)
    ]


def _remove(text: str, matches: list) -> str:
    ranges = sorted((m.start(), m.end()) for m in matches)
    result = []
    end = 0
    for start, stop in ranges:
        if start >= end:
            result.append(text[end:start])
        end = max(end, stop)
    result.append(text[end:])
    return "".join(result)


def _clean(text: str) -> str:
    """Preserve code whitespace while collapsing excessive blank lines in prose."""
    result = []
    end = 0
    for start, stop in sorted(_protected_ranges(text)):
        if start < end:
            continue
        result.append(re.sub(r"\n{3,}", "\n\n", text[end:start]))
        result.append(text[start:stop])
        end = stop
    result.append(re.sub(r"\n{3,}", "\n\n", text[end:]))
    return "".join(result).strip()


def sticker_controls(text: str) -> tuple[str, bool]:
    """Strip legacy image control tags outside code blocks without guessing an image."""
    body = text or ""
    matches = [m for rx in _compile_patterns(("表情", "表情包")) for m in _matches(rx, body)]
    return (_remove(body, matches).strip(), True) if matches else (body, False)


def strip_vision_file_citations(text: str) -> str:
    """剔除上游视觉网关吐出的 `1. file.jpg\\n2. file.jpg` 类图片引用伪影，不影响代码块与正常正文。"""
    body = str(text or "")
    if not body:
        return body
    matches = _matches(_VISION_FILE_CITE_RX, body)
    if not matches:
        return body
    return _clean(_remove(body, matches))


def parse(text: str) -> tuple:
    """返回 (纯文本, 动作列表)。动作 = (类型, 参数)。"""
    sq, an = _compiled()
    if sq is None:
        return strip_vision_file_citations(text).strip(), []
    kinds = feature.marker_kinds()
    body = text or ""
    actions = []
    matches = []
    for rx in (sq, an):
        for m in _matches(rx, body):
            kind = kinds.get(m.group(1), "voice")
            arg = (m.group(2) or "").strip()
            actions.append((kind, arg))
            matches.append(m)
    clean = strip_vision_file_citations(_clean(_remove(body, matches)))
    return clean, actions


def strip(text: str) -> str:
    return parse(text)[0]


def strip_for_display(text: str) -> str:
    """Strip action syntax for channels without an action dispatcher.

    The registry remains the source for current feature markers. The small
    fallback set only covers known action markers so desktop-only startup
    cannot expose or accidentally display an internal action.
    """
    kinds = feature.marker_kinds()
    display_kinds = {**kinds, **{word: "display_only" for word in _DISPLAY_ONLY_MARKERS}}
    sq, an = _compile_patterns(display_kinds)
    visible = str(text or "")
    matches = [m for rx in (sq, an) for m in _matches(rx, visible)]
    return strip_vision_file_citations(_clean(_remove(visible, matches)))
