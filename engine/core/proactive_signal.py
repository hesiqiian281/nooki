"""群聊主动冒泡的轻量接力信号；不读取正文、不改变聊天路由。"""
from __future__ import annotations

import threading
import time

_LOCK = threading.Lock()
_COUNTS = {"answered": 0, "unanswered": 0, "neutral": 0}
_LAST_REASON = "neutral"
RESPONSE_WINDOW_SECONDS = 5 * 60
ANSWERED_FACTOR = 0.90
UNANSWERED_FACTOR = 1.15


def assess(rows, *, now: float | None = None,
           window_seconds: float = RESPONSE_WINDOW_SECONDS,
           bot_qqs=None) -> dict:
    """判断主动冒泡后 5 分钟内是否有人明确 @ / 回复机器人。

    用消息时间差而不是“当前时间距冒泡多久”判定，这样下次几小时后排期时，
    仍能识别接力窗口内发生过的回应。普通群消息和转发不算回应。
    """
    stamp = time.time() if now is None else float(now)
    known_bots = {str(uid) for uid in (bot_qqs or ())}
    latest = None
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        if row.get("role") != "assistant" or str(row.get("kind") or "") != "proactive":
            continue
        try:
            ts = float(row.get("ts") or 0)
        except (TypeError, ValueError):
            continue
        if ts > 0 and (latest is None or ts > latest):
            latest = ts
    if latest is None or latest > stamp:
        return {"reason": "neutral", "factor": 1.0}
    response_deadline = latest + max(0.0, float(window_seconds))
    for row in rows or ():
        if not isinstance(row, dict) or row.get("role") != "user":
            continue
        if str(row.get("kind") or "") == "forward":
            continue
        if str(row.get("uid") or "") in known_bots:
            continue
        meta = row.get("meta")
        if not isinstance(meta, dict) or str(meta.get("directed_to_self") or "") != "1":
            continue
        try:
            ts = float(row.get("ts") or 0)
        except (TypeError, ValueError):
            continue
        if latest < ts <= response_deadline:
            return {"reason": "answered", "factor": ANSWERED_FACTOR}
    if stamp < response_deadline:
        return {"reason": "neutral", "factor": 1.0}
    return {"reason": "unanswered", "factor": UNANSWERED_FACTOR}


def clamp_interval(delay: float, *, minimum: float, maximum: float) -> float:
    """无论来源倍率或信号如何，都限制在用户配置的合法区间。"""
    lo, hi = float(minimum), float(maximum)
    if hi < lo:
        hi = lo
    return max(lo, min(hi, float(delay)))


def adjust(delay: float, signal: dict, *, minimum: float, maximum: float) -> float:
    """应用接力信号并始终夹在用户配置的间隔区间内。"""
    value = float(delay)
    reason = str((signal or {}).get("reason") or "neutral")
    if reason == "answered":
        value *= ANSWERED_FACTOR
    elif reason == "unanswered":
        value *= UNANSWERED_FACTOR
    return clamp_interval(value, minimum=minimum, maximum=maximum)


def record_decision(signal: dict) -> None:
    global _LAST_REASON
    reason = str((signal or {}).get("reason") or "neutral")
    if reason not in _COUNTS:
        reason = "neutral"
    with _LOCK:
        _COUNTS[reason] += 1
        _LAST_REASON = reason


def snapshot(*, enabled: bool = False) -> dict:
    with _LOCK:
        return {"enabled": bool(enabled), **_COUNTS.copy(), "last_reason": _LAST_REASON}


def reset() -> None:
    """测试用：清空进程内统计。"""
    global _LAST_REASON
    with _LOCK:
        for key in _COUNTS:
            _COUNTS[key] = 0
        _LAST_REASON = "neutral"
