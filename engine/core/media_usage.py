"""Content-free multimodal measurements (not a billing ledger)."""
from __future__ import annotations

import asyncio
import contextvars
import threading
import time

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "media_usage.json"
_cache: dict | None = None
_lock = threading.RLock()
_restore_in_progress = False
_KINDS = {"tts", "asr", "draw", "sticker_vision", "chat_vision"}
_current_llm_usage = contextvars.ContextVar("media_llm_usage", default=None)


def note_llm_usage(raw) -> None:
    """Attribute provider-reported tokens to a tracked vision request only."""
    bucket = _current_llm_usage.get()
    if not isinstance(bucket, dict) or not isinstance(raw, dict):
        return
    for key, source in (("prompt_tokens", "prompt_tokens"),
                        ("completion_tokens", "completion_tokens")):
        try:
            bucket[key] += max(0, int(raw.get(source) or 0))
        except (TypeError, ValueError):
            pass


def reload() -> None:
    global _cache, _restore_in_progress
    # 备份恢复期间不能在 record() 正写盘时丢掉其缓存引用。
    with _lock:
        _cache = None
        _restore_in_progress = False


def prepare_restore() -> None:
    """暂停计量落盘，并等待已开始的写入完成后再替换数据文件。"""
    global _restore_in_progress
    with _lock:
        _restore_in_progress = True


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("days", {})
    return _cache


def record(kind: str, *, success: bool, elapsed_ms: float,
           input_chars: int = 0, prompt_tokens: int = 0,
           completion_tokens: int = 0, completed: bool | None = None,
           error: bool = False) -> None:
    if kind not in _KINDS:
        raise ValueError("unknown media usage kind")
    with _lock:
        # 备份恢复期间丢弃这类非关键遥测，防止旧缓存覆盖刚恢复的数据。
        if _restore_in_progress:
            return
        day = time.strftime("%Y-%m-%d")
        data = _load()
        days = data["days"]
        row = days.setdefault(day, {}).setdefault(kind, {"calls": 0, "success": 0,
                                                        "failure": 0, "latency_ms": 0})
        row["calls"] += 1
        row["success" if success else "failure"] += 1
        # success/failure 保持“是否得到可用结果”的旧语义；completed/errors
        # 单独描述调用是否正常返回，二者不能混为一谈（例如识图无匹配标签）。
        row["completed"] = int(row.get("completed") or 0) + int(
            bool(success) if completed is None else bool(completed))
        row["errors"] = int(row.get("errors") or 0) + int(bool(error))
        row["latency_ms"] += max(0, min(600000, int(elapsed_ms)))
        for key, value in (("input_chars", input_chars), ("prompt_tokens", prompt_tokens),
                           ("completion_tokens", completion_tokens)):
            if value:
                row[key] = int(row.get(key) or 0) + max(0, int(value))
        for old in sorted(days)[:-30]:
            days.pop(old, None)
        try:
            FILE.parent.mkdir(parents=True, exist_ok=True)
            jsonstore.dump(FILE, data, indent=1)
        except Exception as exc:  # noqa: BLE001
            logger.warning("多模态计数写入失败: {}", exc)


def today() -> dict:
    with _lock:
        return {kind: dict(row) for kind, row in
                (_load()["days"].get(time.strftime("%Y-%m-%d")) or {}).items()}


def month_to_date() -> dict:
    """当前月仍保留的多模态计量；只汇总数字，不含内容。"""
    prefix = time.strftime("%Y-%m-")
    with _lock:
        result = {}
        for day, kinds in (_load().get("days") or {}).items():
            if not str(day).startswith(prefix) or not isinstance(kinds, dict):
                continue
            for kind, row in kinds.items():
                if kind not in _KINDS or not isinstance(row, dict):
                    continue
                target = result.setdefault(kind, {})
                for field, value in row.items():
                    if isinstance(value, (int, float)) and not isinstance(value, bool):
                        target[field] = target.get(field, 0) + value
        return result


async def track(kind: str, operation, *, input_chars: int = 0) -> object:
    """Measure a call without letting telemetry failure affect the feature."""
    start = time.monotonic()
    bucket = {"prompt_tokens": 0, "completion_tokens": 0}
    token = _current_llm_usage.set(bucket)
    try:
        result = await operation()
    except BaseException as exc:
        _current_llm_usage.reset(token)
        if not isinstance(exc, Exception):
            raise
        try:
            await asyncio.to_thread(record, kind, success=False,
                                    elapsed_ms=(time.monotonic() - start) * 1000,
                                    input_chars=input_chars,
                                    prompt_tokens=bucket["prompt_tokens"],
                                    completion_tokens=bucket["completion_tokens"],
                                    completed=False, error=True)
        except Exception:  # noqa: BLE001
            pass
        raise
    _current_llm_usage.reset(token)
    try:
        await asyncio.to_thread(record, kind, success=bool(result),
                                elapsed_ms=(time.monotonic() - start) * 1000,
                                input_chars=input_chars,
                                prompt_tokens=bucket["prompt_tokens"],
                                completion_tokens=bucket["completion_tokens"],
                                completed=True, error=False)
    except Exception:  # noqa: BLE001
        pass
    return result
