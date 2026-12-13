"""只保存群聊表达的聚合指标，不保存聊天正文或会话/用户标识。"""
from __future__ import annotations

import atexit
import hashlib
import json
import re
import threading
import time
from datetime import datetime, timedelta

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "reply_metrics.json"
RETENTION_DAYS = 30
_LOCK = threading.RLock()
_WRITE_LOCK = threading.Lock()
_cache: dict | None = None
_SAVE_TIMER: threading.Timer | None = None
_SAVE_PENDING = False

_CANNED_PATTERNS = tuple(re.compile(x, re.I) for x in (
    r"作为(?:一个)?AI(?:语言模型)?",
    r"很高兴(?:能)?为你服务",
    r"希望(?:这|以上)?能帮到你",
    r"如果还有(?:其他|别的)问题",
    r"(?:如有|有任何)问题.{0,8}随时",
    r"请随时告诉我",
    r"感谢你的提问",
))
_COUNTERS = ("n", "chars", "short", "question", "emoji", "canned",
             "proactive", "direct_at")


def fingerprint(parts) -> str:
    """用稳定提示词来源生成短版本号；只返回摘要，不落盘原始提示词。"""
    # 三列都进指纹：name 区分同文案的不同角色/功能，src 区分来源，text
    # 覆盖模式与群聊风格。用户本轮消息不在 parts 里，否则每条回复都变成
    # 新版本，表达指标就无法比较一次提示词调整前后的变化。
    stable = []
    for row in parts or ():
        if not isinstance(row, dict):
            continue
        stable.append((str(row.get("name") or ""), str(row.get("src") or ""),
                       str(row.get("text") or "")))
    payload = json.dumps(stable, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]


def _empty_counts() -> dict:
    return {key: 0 for key in _COUNTERS}


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        if not isinstance(_cache.get("days"), dict):
            _cache = {"days": {}}
    return _cache


def _copy_locked() -> dict:
    return json.loads(json.dumps(_load(), ensure_ascii=False))


def _persist() -> None:
    with _WRITE_LOCK:
        with _LOCK:
            _prune_locked()
            payload = _copy_locked()
        jsonstore.dump(FILE, payload, indent=None)


def _save_deferred() -> None:
    global _SAVE_TIMER, _SAVE_PENDING
    while True:
        with _LOCK:
            if not _SAVE_PENDING:
                _SAVE_TIMER = None
                return
            _SAVE_PENDING = False
        try:
            _persist()
        except Exception as exc:  # noqa: BLE001
            logger.warning("回复表达统计保存失败: {}", exc)
            with _LOCK:
                _SAVE_TIMER = None
                return


def _schedule_save_locked() -> None:
    global _SAVE_TIMER, _SAVE_PENDING
    _SAVE_PENDING = True
    if _SAVE_TIMER is None:
        _SAVE_TIMER = threading.Timer(0.2, _save_deferred)
        _SAVE_TIMER.daemon = True
        _SAVE_TIMER.start()


def _prune_locked(now: float | None = None) -> None:
    days = _load().get("days") or {}
    cutoff = (datetime.fromtimestamp(time.time() if now is None else now).date()
              - timedelta(days=RETENTION_DAYS - 1)).isoformat()
    for day in list(days):
        if str(day) < cutoff:
            days.pop(day, None)


def record(text: str, *, persona: str = "", prompt_version: str = "unknown",
           proactive: bool = False, direct_at: bool = False,
           now: float | None = None) -> None:
    """记录一条回复的结构指标；text 只在内存中用于计算，不进入存储。"""
    content = str(text or "").strip()
    if not content:
        return
    stamp = time.time() if now is None else float(now)
    day = datetime.fromtimestamp(stamp).date().isoformat()
    version = re.sub(r"[^0-9a-f]", "", str(prompt_version or "").lower())[:12]
    if len(version) < 8:
        version = "unknown"
    label = str(persona or "默认").strip()[:32] or "默认"
    has_emoji = any(
        0x1F000 <= ord(ch) <= 0x1FAFF or 0x2600 <= ord(ch) <= 0x27BF
        for ch in content
    )
    counters = {
        "n": 1,
        "chars": len(content),
        "short": int(len(content) <= 40),
        "question": int(content.rstrip().endswith(("?", "？"))),
        "emoji": int(has_emoji),
        "canned": int(any(pattern.search(content) for pattern in _CANNED_PATTERNS)),
        "proactive": int(bool(proactive)),
        "direct_at": int(bool(direct_at)),
    }
    with _LOCK:
        data = _load()
        _prune_locked(stamp)
        day_rows = data.setdefault("days", {}).setdefault(day, {})
        row = day_rows.setdefault(version, {"persona": label, **_empty_counts()})
        row["persona"] = label
        for key, value in counters.items():
            row[key] = int(row.get(key, 0) or 0) + value
        lengths = row.get("lengths")
        if not isinstance(lengths, dict):
            lengths = row["lengths"] = {}
        length_key = str(len(content))
        lengths[length_key] = int(lengths.get(length_key, 0) or 0) + 1
        _schedule_save_locked()


def _ratio(value: int, total: int) -> float:
    return round(value / total, 3) if total else 0.0


def is_canned(text: str) -> bool:
    """Whether a plain reply matches one of the aggregate-only canned phrases."""
    content = str(text or "").strip()
    return bool(content and any(pattern.search(content) for pattern in _CANNED_PATTERNS))


def _median_length(lengths: dict, total: int, chars: int) -> float:
    """有长度直方图时返回精确中位数；旧数据用均值兼容回退。"""
    counts = []
    observed = 0
    for raw_length, raw_count in (lengths or {}).items():
        try:
            length, count = int(raw_length), int(raw_count)
        except (TypeError, ValueError):
            continue
        if length < 0 or count <= 0:
            continue
        counts.append((length, count))
        observed += count
    if observed != total or not total:
        return round(chars / total, 1) if total else 0.0
    counts.sort()
    targets = ((total - 1) // 2, total // 2)
    values = []
    cumulative = 0
    target_index = 0
    for length, count in counts:
        next_cumulative = cumulative + count
        while target_index < len(targets) and targets[target_index] < next_cumulative:
            values.append(length)
            target_index += 1
        cumulative = next_cumulative
        if target_index == len(targets):
            break
    return round(sum(values) / len(values), 1) if values else 0.0


def snapshot(days: int = 7, *, now: float | None = None) -> dict:
    """返回最近 N 天按人设/提示词版本合并的统计，不暴露任何聊天内容。"""
    stamp = time.time() if now is None else float(now)
    span = max(1, min(RETENTION_DAYS, int(days)))
    today = datetime.fromtimestamp(stamp).date()
    start = (today - timedelta(days=span - 1)).isoformat()
    with _LOCK:
        source = _copy_locked().get("days") or {}
    totals: dict[str, dict] = {}
    daily = []
    for day in sorted(source):
        if str(day) < start or str(day) > today.isoformat():
            continue
        day_total = 0
        for version, row in (source.get(day) or {}).items():
            if not isinstance(row, dict):
                continue
            total = max(0, int(row.get("n", 0) or 0))
            if not total:
                continue
            day_total += total
            agg = totals.setdefault(version, {
                "version": version, "persona": str(row.get("persona") or "默认"),
                **_empty_counts(), "lengths": {}, "last_day": str(day),
            })
            agg["last_day"] = max(agg["last_day"], str(day))
            for key in _COUNTERS:
                agg[key] += int(row.get(key, 0) or 0)
            for raw_length, raw_count in (row.get("lengths") or {}).items():
                try:
                    length, count = int(raw_length), int(raw_count)
                except (TypeError, ValueError):
                    continue
                if length >= 0 and count > 0:
                    key = str(length)
                    agg["lengths"][key] = agg["lengths"].get(key, 0) + count
        daily.append({"day": str(day), "count": day_total})
    versions = []
    for row in totals.values():
        n = row["n"]
        versions.append({
            "version": row["version"], "persona": row["persona"],
            "last_day": row["last_day"], "count": n,
            "avg_chars": round(row["chars"] / n, 1),
            "median_chars": _median_length(row["lengths"], n, row["chars"]),
            "short_rate": _ratio(row["short"], n),
            "question_rate": _ratio(row["question"], n),
            "emoji_rate": _ratio(row["emoji"], n),
            "canned_rate": _ratio(row["canned"], n),
            "proactive_rate": _ratio(row["proactive"], n),
            "direct_at_rate": _ratio(row["direct_at"], n),
        })
    versions.sort(key=lambda row: (row["count"], row["last_day"]), reverse=True)
    return {
        "window_days": span,
        "retention_days": RETENTION_DAYS,
        "sample_count": sum(row["count"] for row in versions),
        "daily": daily[-span:],
        "versions": versions[:12],
    }


def prepare_restore() -> None:
    """备份恢复覆盖文件前，停止后台写入且丢弃旧缓存。"""
    global _SAVE_TIMER, _SAVE_PENDING, _cache
    timer = _SAVE_TIMER
    if timer is not None and timer is not threading.current_thread():
        timer.cancel()
        timer.join(timeout=2.0)
    with _LOCK:
        _SAVE_TIMER = None
        _SAVE_PENDING = False
        _cache = None


def reload() -> None:
    prepare_restore()


def flush() -> None:
    global _SAVE_PENDING, _SAVE_TIMER
    timer = _SAVE_TIMER
    if timer is not None and timer is not threading.current_thread():
        timer.join(timeout=2.0)
    with _LOCK:
        pending = _SAVE_PENDING
        if pending:
            _SAVE_PENDING = False
        _SAVE_TIMER = None
    if pending:
        try:
            _persist()
        except Exception as exc:  # noqa: BLE001
            logger.warning("回复表达统计退出前保存失败: {}", exc)


atexit.register(flush)
