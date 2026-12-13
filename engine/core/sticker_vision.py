"""斗图图片的可选视觉标签识别。

这里只负责把一张纯表情图片映射到现有图库标签，不参与消息路由，也不负责选图。
默认关闭：视觉识别失败、超时、标签不在图库内时，调用方继续走原来的随机选图。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections import OrderedDict

from nonebot.log import logger

from . import images, llm, memes, runtime

_CACHE_TTL = 600.0
_CACHE_MAX = 128
_cache: OrderedDict[str, tuple[float, str | None]] = OrderedDict()
_semaphore: asyncio.Semaphore | None = None
_semaphore_limit = 0
_stats = {
    "calls": 0,
    "hits": 0,
    "success": 0,
    "fallback": 0,
    "timeout": 0,
    "error": 0,
    "invalid": 0,
    "disabled": 0,
}
_SCOPE_PREFIX = "sticker_vision_scope:"


def _number(key: str, default: float, low: float, high: float) -> float:
    try:
        return max(low, min(high, float(runtime.get_setting(key, default))))
    except (TypeError, ValueError):
        return default


def enabled(scope: str = "") -> bool:
    """返回最终开关：会话覆盖 > 全局默认。"""
    base = bool(runtime.get_setting("sticker_vision_enabled", False))
    scope = str(scope or "").strip()
    if not scope:
        return base
    override = runtime.get(_SCOPE_PREFIX + scope)
    return base if override is None else bool(override)


def scope_setting(scope: str) -> dict:
    """给控制台用：返回 override(None/True/False) 和最终生效值。"""
    scope = str(scope or "").strip()
    override = runtime.get(_SCOPE_PREFIX + scope) if scope else None
    return {"override": None if override is None else bool(override),
            "enabled": enabled(scope)}


def set_scope(scope: str, value: bool | None) -> dict:
    """设置会话覆盖；value=None 表示清除覆盖、恢复全局默认。"""
    scope = str(scope or "").strip()
    if not (scope.startswith("group:") or scope.startswith("private:")):
        raise ValueError("只支持 group: 或 private: 会话")
    key = _SCOPE_PREFIX + scope
    if value is None:
        runtime.reset(key)
    else:
        runtime.put(key, bool(value))
    return scope_setting(scope)


def _tags() -> list[str]:
    return [str(x).strip() for x in memes.tags() if str(x).strip()]


def _get_semaphore() -> asyncio.Semaphore:
    global _semaphore, _semaphore_limit
    limit = int(round(_number("sticker_vision_concurrency", 1, 1, 2)))
    if _semaphore is None or _semaphore_limit != limit:
        _semaphore = asyncio.Semaphore(limit)
        _semaphore_limit = limit
    return _semaphore


def _cache_get(key: str):
    item = _cache.get(key)
    if item is None:
        return None, False
    ts, tag = item
    if time.monotonic() - ts > _CACHE_TTL:
        _cache.pop(key, None)
        return None, False
    _cache.move_to_end(key)
    return tag, True


def _cache_put(key: str, tag: str | None) -> None:
    _cache[key] = (time.monotonic(), tag)
    _cache.move_to_end(key)
    while len(_cache) > _CACHE_MAX:
        _cache.popitem(last=False)


def _parse_tag(raw: str, allowed: set[str]) -> str | None:
    text = (raw or "").strip()
    if not text:
        return None
    value = text
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            value = data.get("tag") or data.get("label") or ""
        elif isinstance(data, str):
            value = data
    except (TypeError, ValueError):
        # 兼容少数只返回一个标签、但没有包 JSON 的端点。
        pass
    value = str(value).strip().strip("`'\"。。，,：:").lower()
    if value in allowed:
        return value
    resolved = memes.resolve_tag(value)
    return resolved if resolved in allowed else None


def _prompt(tags: list[str], summary: str = "") -> str:
    hint = (summary or "").strip()
    return (
        "你是 QQ 斗图标签器。只根据图片判断它最接近哪个表情情绪。\n"
        "只能从下面的标签中选一个；如果实在无法判断，返回空字符串。\n"
        "只输出 JSON，不要解释：{\"tag\":\"标签\"}\n"
        "可选标签：" + ", ".join(tags) +
        ("\nQQ 提供的摘要（仅作弱提示）：「" + hint[:40] + "」" if hint else "")
    )


def snapshot() -> dict:
    """控制台展示用的无敏感统计；图片内容和模型原文不落盘。"""
    return {
        "enabled": enabled(),
        "timeout": round(_number("sticker_vision_timeout", 7, 2, 15), 1),
        "concurrency": int(round(_number("sticker_vision_concurrency", 1, 1, 2))),
        **_stats,
        "cache": len(_cache),
    }


async def recognize(event, *, bot=None, scope: str = "") -> tuple[str | None, str]:
    """返回 ``(tag, reason)``；tag 为空时调用方必须回退随机选图。"""
    if not enabled(scope):
        _stats["disabled"] += 1
        return None, "disabled"
    from . import media_usage

    start = time.monotonic()
    result = await _recognize_impl(event, bot=bot, scope=scope)
    # 计量的是实际视觉模型调用；缓存命中和图片下载失败不产生模型费用。
    if result[1] in {"vision", "invalid_tag", "timeout", "error"}:
        try:
            await asyncio.to_thread(media_usage.record, "sticker_vision",
                                    success=bool(result[0]),
                                    elapsed_ms=(time.monotonic() - start) * 1000,
                                    completed=result[1] not in {"timeout", "error"},
                                    error=result[1] in {"timeout", "error"})
        except Exception:  # noqa: BLE001
            pass
    return result


async def _recognize_impl(event, *, bot=None, scope: str = "") -> tuple[str | None, str]:

    tags = _tags()
    if not tags:
        _stats["fallback"] += 1
        return None, "empty_gallery"

    try:
        urls, problems = await images.segments_to_data_urls_with_errors(
            event.message, limit=1, bot=bot, include_stickers=True)
    except Exception as exc:  # noqa: BLE001
        _stats["error"] += 1
        _stats["fallback"] += 1
        logger.debug("斗图视觉：图片转换失败 {}", type(exc).__name__)
        return None, "image_error"
    if not urls:
        _stats["fallback"] += 1
        return None, "image_unavailable" if problems else "no_image"

    key = hashlib.sha256(urls[0].encode("utf-8", "ignore")).hexdigest()
    cached, found = _cache_get(key)
    if found:
        _stats["hits"] += 1
        return cached, "cache" if cached else "cache_unknown"

    _stats["calls"] += 1
    allowed = set(tags)
    try:
        async with _get_semaphore():
            raw = await asyncio.wait_for(
                llm.chat_vision(_prompt(tags), urls, max_tokens=80, temperature=0),
                timeout=_number("sticker_vision_timeout", 7, 2, 15),
            )
    except asyncio.TimeoutError:
        _stats["timeout"] += 1
        _stats["fallback"] += 1
        _cache_put(key, None)
        logger.info("斗图视觉：识别超时，回退随机图")
        return None, "timeout"
    except Exception as exc:  # noqa: BLE001
        _stats["error"] += 1
        _stats["fallback"] += 1
        _cache_put(key, None)
        logger.info("斗图视觉：识别失败 {}，回退随机图", type(exc).__name__)
        return None, "error"

    tag = _parse_tag(raw, allowed)
    _cache_put(key, tag)
    if tag:
        _stats["success"] += 1
        return tag, "vision"
    _stats["invalid"] += 1
    _stats["fallback"] += 1
    logger.info("斗图视觉：模型返回了图库外标签，回退随机图")
    return None, "invalid_tag"
