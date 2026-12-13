"""消息路由与回复决策追踪。

不保存完整消息正文，只保留短摘要、范围和决策字段，方便定位「为什么
抢话/为什么没回/为什么走错功能」，也避免控制台把隐私聊天完整暴露出来。
"""
from __future__ import annotations

import time
from collections import deque

from nonebot.log import logger

_ROWS: deque[dict] = deque(maxlen=240)


def _text(value, limit: int = 100) -> str:
    return str(value or "").replace("\r", " ").replace("\n", " ")[:limit]


def record(event, *, feature: str, status: str = "ok", reason: str = "",
           state: dict | None = None, elapsed: float = 0.0, error_id: str = "") -> None:
    """记录一次最终路由结果。任何记录失败都不应影响机器人。"""
    try:
        from nonebot.adapters.onebot.v11 import GroupMessageEvent

        is_group = isinstance(event, GroupMessageEvent)
        scope = ("group:" + str(getattr(event, "group_id", ""))) if is_group else (
            "private:" + str(getattr(event, "user_id", "")))
        behavior = (state or {}).get("behavior") or {}
        row = {
            "time": time.time(),
            "scope": scope,
            "feature": _text(feature, 50),
            "status": _text(status, 30),
            "reason": _text(reason or behavior.get("reason")
                             or behavior.get("route_reason")
                             or (state or {}).get("skip_reason"), 180),
            "decision": behavior.get("decision"),
            "to_me": behavior.get("to_me"),
            "relevant": behavior.get("relevant"),
            "from_other_bot": behavior.get("from_other_bot"),
            "message_id": _text(getattr(event, "message_id", ""), 50),
            "text": _text(event.get_plaintext(), 100),
            "elapsed": round(float(elapsed or 0), 3),
            "error_id": _text(error_id, 20),
        }
        _ROWS.appendleft(row)
    except Exception as exc:  # noqa: BLE001
        logger.debug("记录消息路由追踪失败: {}", exc)


def snapshot(limit: int = 60) -> list[dict]:
    return list(_ROWS)[:max(1, min(int(limit or 60), 240))]


def clear() -> None:
    _ROWS.clear()
