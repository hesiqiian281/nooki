"""统一发送层：文本分片、表情包、语音，默认不引用原消息。"""
import asyncio
import random
import re
from dataclasses import dataclass
from pathlib import Path

from nonebot.adapters.onebot.v11 import (
    GroupMessageEvent,
    Message,
    MessageEvent,
    MessageSegment,
)
from nonebot.log import logger

from . import config, qqfmt
from .chat_presentation import is_structured, desktop_messages

# 模型偶尔会把“我先不接/我不参与”写成一整句括号旁白。
# 这类内容不是给群友看的正文，发送层再兜一次，避免不同功能入口漏掉。
_NARRATION_HINTS = (
    "不接", "不回复", "沉默", "没点我", "判断", "不参与", "跳过",
)
_NARRATION_RE = re.compile(r"^[（(][^）)]{0,60}[）)]$")


@dataclass(frozen=True)
class SendResult:
    """文本分段发送结果，供聊天记录区分完整、部分与未交付。"""

    sent_chunks: int
    total_chunks: int
    delivered_text: str

    @property
    def complete(self) -> bool:
        return self.total_chunks > 0 and self.sent_chunks == self.total_chunks


def looks_like_narration(text: str) -> bool:
    """判断是否是模型写出的短括号旁白，而不是正常回复。"""
    value = re.sub(r"\s+", "", str(text or "").strip())
    return bool(value and _NARRATION_RE.fullmatch(value)
                and any(word in value for word in _NARRATION_HINTS))


def file_uri(path) -> str:
    """本地路径 -> OneBot 能识别的 file:// URI。"""
    p = Path(path).resolve()
    return "file:///" + str(p).replace("\\", "/").lstrip("/")


def _reply_prefix(event: MessageEvent) -> Message:
    if isinstance(event, GroupMessageEvent):
        return Message(MessageSegment.reply(event.message_id))
    return Message()


def split_text(text: str, limit: int | None = None, *, preserve_whitespace: bool = False) -> list:
    """按段落/换行切分成不超过 limit 的若干片。"""
    if limit is None:
        limit = config.MAX_REPLY_LEN
    try:
        limit = max(1, int(limit))
    except (TypeError, ValueError, OverflowError):
        limit = max(1, int(config.MAX_REPLY_LEN or 1))
    text = (text or "") if preserve_whitespace else (text or "").strip()
    if not text.strip():
        return []
    if len(text) <= limit:
        return [text]
    chunks, cur = [], ""
    for line in text.splitlines(True):
        while len(line) > limit:  # 单行过长，硬切
            if cur:
                chunks.append(cur)
                cur = ""
            piece = line[:limit]
            if not piece:  # 防止未来改动令切分循环无法前进
                piece, line = line[0], line[1:]
            else:
                line = line[len(piece):]
            chunks.append(piece)
        if len(cur) + len(line) > limit:
            chunks.append(cur)
            cur = line
        else:
            cur += line
    if cur and (preserve_whitespace or cur.strip()):
        chunks.append(cur)
    if preserve_whitespace:
        return [c for c in chunks if c]
    return [c.strip() for c in chunks if c.strip()]


def _human_setting(key: str, default):
    """Read live console overrides while preserving each setting's .env default."""
    from . import runtime

    name = str(key or "").strip().lower()
    if name.startswith("human_"):
        name = name[len("human_"):]
    return runtime.get_setting("human_" + name, default)


def _human_bool(key: str, default: bool) -> bool:
    value = _human_setting(key, default)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on", "开", "是"}
    return bool(value)


def _human_number(key: str, default: float, *, minimum: float = 0,
                  maximum: float = 3, integer: bool = False) -> float | int:
    try:
        value = float(_human_setting(key, default))
    except (TypeError, ValueError, OverflowError):
        value = float(default)
    if not (value == value and abs(value) != float("inf")):
        value = float(default)
    value = min(maximum, max(minimum, value))
    return int(value) if integer else value


def _natural_chunks(text: str, *, group: bool = False, mode: str = 'companion') -> list:
    """优先按聊天段落分成少量消息，再用硬上限兜底。"""
    hard = split_text(text, preserve_whitespace=is_structured(text))
    if mode == 'work' or is_structured(text):
        return hard
    # 同一聊天分条规则用于 QQ 私聊/群聊与桌面；群聊调用方仍尊重关闭开关。
    explicit = desktop_messages(text, mode=mode)
    if len(explicit) > 1:
        return [piece for chunk in explicit for piece in split_text(chunk)]
    threshold = _human_number("HUMAN_SPLIT_THRESHOLD", config.HUMAN_SPLIT_THRESHOLD,
                              minimum=60, maximum=100000, integer=True)
    if group:
        # 群里多条发送必须保守：短回复仍是一条；只对较长、确有句末边界的
        # 中文回复分段。URL/代码中的 ASCII 标点不算边界。
        if len(text) < max(160, threshold):
            return hard
        sentences = [piece.strip() for piece in re.split(r"(?<=[。！？])\s*", text)
                     if piece.strip()]
        if len(sentences) < 2:
            return hard
        target = max(75, len(text) // min(3, len(sentences)))
        chunks, current = [], ""
        for sentence in sentences:
            candidate = current + sentence
            if current and len(candidate) > target and len(chunks) < 2:
                chunks.append(current)
                current = sentence
            else:
                current = candidate
        if current:
            chunks.append(current)
        result = [piece for chunk in chunks for piece in split_text(chunk)]
        return result if len(result) > 1 else hard
    if (len(text) <= threshold
            or len(re.findall(r"\n\s*\n", text)) < 1):
        return hard
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    if len(paragraphs) < 2:
        return hard
    max_chunks = min(3, len(paragraphs))
    target = max(threshold, len(text) // max_chunks)
    chunks, current = [], ""
    for paragraph in paragraphs:
        candidate = (current + "\n\n" + paragraph).strip() if current else paragraph
        if current and len(candidate) > target and len(chunks) < max_chunks - 1:
            chunks.append(current)
            current = paragraph
        else:
            current = candidate
    if current:
        chunks.append(current)
    # 每段仍服从全局最大长度，避免自然分段绕过 MAX_REPLY_LEN。
    result = []
    for chunk in chunks:
        result.extend(split_text(chunk))
    return result or hard


async def _human_delay(event: MessageEvent, text: str) -> None:
    """私聊给一点阅读/输入缓冲；群聊不加首条延迟，避免抢话变慢。"""
    if (not _human_bool("HUMAN_REPLY_DELAY", config.HUMAN_REPLY_DELAY)
            or isinstance(event, GroupMessageEvent)
            or len(text) < 12):
        return
    low = _human_number("HUMAN_REPLY_DELAY_MIN", config.HUMAN_REPLY_DELAY_MIN)
    high = max(low, _human_number("HUMAN_REPLY_DELAY_MAX", config.HUMAN_REPLY_DELAY_MAX))
    scale = min(1.0, max(0.25, len(text) / 120.0))
    upper = low + (high - low) * scale
    await asyncio.sleep(random.uniform(low, max(low, upper)))


async def send_text(bot, event: MessageEvent, text: str, quote: bool = False, *, mode: str = 'companion') -> SendResult:
    if looks_like_narration(text):
        logger.info("发送层丢弃模型旁白，不把控制说明发给用户：{}", text[:80])
        return SendResult(0, 0, "")
    keep_together = is_structured(text)
    if config.QQ_PLAIN_FORMAT:
        text = qqfmt.to_qq(text)
    else:
        text = qqfmt.code_to_qq(text)
    # 原有显式关闭仍有效；自然分条最多三条，逐条回执后才等待并发下一条。
    is_group = isinstance(event, GroupMessageEvent)
    chunks = (split_text(text, preserve_whitespace=True) if keep_together else _natural_chunks(text, group=is_group, mode=mode)
              if not is_group or _human_bool("HUMAN_GROUP_SPLIT", config.HUMAN_GROUP_SPLIT)
              else split_text(text))
    if not chunks:
        return SendResult(0, 0, "")
    await _human_delay(event, text)
    first = True
    delivered = []
    for index, chunk in enumerate(chunks, 1):
        if not first:
            # A distinct message needs a reading gap even when initial delay
            # is disabled. Honour slower overrides, never burst at zero delay.
            low = _human_number("HUMAN_CHUNK_DELAY_MIN", config.HUMAN_CHUNK_DELAY_MIN, minimum=1.5, maximum=6)
            high = max(low, _human_number("HUMAN_CHUNK_DELAY_MAX",
                                          config.HUMAN_CHUNK_DELAY_MAX, minimum=3.5, maximum=6))
            await asyncio.sleep(random.uniform(low, high))
        msg = _reply_prefix(event) if (quote and first) else Message()
        msg += MessageSegment.text(chunk)
        try:
            await bot.send(event, msg)
        except Exception as e:
            logger.warning("分段发送失败：第 {}/{} 段，已发送 {} 段（{}）：{}",
                           index, len(chunks), len(delivered), type(e).__name__, e)
            if not delivered:
                raise
            return SendResult(len(delivered), len(chunks), "\n".join(delivered))
        delivered.append(chunk)
        first = False
    return SendResult(len(delivered), len(chunks), "\n".join(delivered))


def qq_text(text: str) -> Message:
    """把一段文字按 QQFMT 设置转成 QQ 友好格式，包成 Message（主动发消息用）。"""
    if config.QQ_PLAIN_FORMAT:
        text = qqfmt.to_qq(text)
    else:
        text = qqfmt.code_to_qq(text)
    return Message(MessageSegment.text(text))


def image_segment(path) -> Message:
    """本地图片 -> Message（主动发图用）。"""
    return Message(MessageSegment.image(file=file_uri(path)))


def record_segment(path) -> Message:
    """本地语音 -> Message（主动发语音用）。"""
    return Message(MessageSegment.record(file=file_uri(path)))


async def send_sticker(bot, event: MessageEvent, path, caption: str = "",
                       quote: bool = False) -> None:
    if not path or not Path(path).is_file():
        logger.warning("表情包文件不存在: {}", path)
        return
    msg = (_reply_prefix(event) if quote else Message()) + MessageSegment.image(
        file=file_uri(path))
    if caption:
        msg += MessageSegment.text(caption)
    await bot.send(event, msg)


async def send_voice(bot, event: MessageEvent, path, quote: bool = False) -> None:
    if not path or not Path(path).is_file():
        logger.warning("语音文件不存在: {}", path)
        return
    msg = (_reply_prefix(event) if quote else Message()) + MessageSegment.record(
        file=file_uri(path))
    await bot.send(event, msg)


async def send_image(bot, event: MessageEvent, path, caption: str = "",
                     quote: bool = False) -> None:
    if not path or not Path(path).is_file():
        logger.warning("图片文件不存在: {}", path)
        return
    msg = (_reply_prefix(event) if quote else Message()) + MessageSegment.image(
        file=file_uri(path))
    if caption:
        msg += MessageSegment.text(caption)
    await bot.send(event, msg)
