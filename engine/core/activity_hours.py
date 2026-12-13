"""按会话近期活跃时段轻量调整主动冒泡间隔；不保存用户或群的画像。"""
from __future__ import annotations

import time
from datetime import datetime

LOOKBACK_DAYS = 30
MIN_MESSAGES = 24
MIN_ACTIVE_DAYS = 3
MIN_FACTOR = 0.88
MAX_FACTOR = 1.12


def assess(rows, *, target_ts: float, now: float | None = None,
           bot_qqs=None, lookback_days: int = LOOKBACK_DAYS,
           min_messages: int = MIN_MESSAGES,
           min_active_days: int = MIN_ACTIVE_DAYS) -> dict:
    """估计候选发送时刻的活跃度；样本不足或数据坏时原样排期。"""
    stamp = time.time() if now is None else float(now)
    cutoff = stamp - max(1, int(lookback_days)) * 86400
    known_bots = {str(uid) for uid in (bot_qqs or ())}
    hours = [0] * 24
    dates = set()
    samples = 0
    for row in rows or ():
        if not isinstance(row, dict) or row.get("role") != "user":
            continue
        if str(row.get("kind") or "") == "forward":
            continue
        if str(row.get("uid") or "") in known_bots:
            continue
        try:
            ts = float(row.get("ts") or 0)
            if not cutoff <= ts <= stamp:
                continue
            local = time.localtime(ts)
            day = datetime.fromtimestamp(ts).date()
        except (TypeError, ValueError, OSError, OverflowError):
            continue
        hours[local.tm_hour] += 1
        dates.add(day)
        samples += 1

    result = {
        "reason": "insufficient_samples", "factor": 1.0,
        "samples": samples, "active_days": len(dates),
    }
    if samples < max(1, int(min_messages)) or len(dates) < max(1, int(min_active_days)):
        return result
    try:
        target_hour = time.localtime(float(target_ts)).tm_hour
    except (TypeError, ValueError, OSError, OverflowError):
        result["reason"] = "invalid_target"
        return result

    # 邻近小时做平滑，避免恰好跨整点就产生突变。
    activity = (0.5 * hours[target_hour]
                + 0.25 * hours[(target_hour - 1) % 24]
                + 0.25 * hours[(target_hour + 1) % 24])
    relative = activity / (samples / 24.0)
    factor = max(MIN_FACTOR, min(MAX_FACTOR, 1.0 + 0.12 * (1.0 - relative)))
    result.update({"reason": "applied", "factor": round(factor, 3),
                   "target_hour": target_hour})
    return result
