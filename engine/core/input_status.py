"""短时保存 OneBot 私聊输入状态，用于轻微避让抢话。"""
from __future__ import annotations

import asyncio
import threading
import time

_TTL_SECONDS = 5.0
_MAX_ENTRIES = 2048
_LOCK = threading.Lock()
# user_id -> (本机单调时钟，事件时间戳)
_TYPING: dict[str, tuple[float, int]] = {}


def scope_enabled(scope: str, scopes: str) -> bool:
    """Limit the optional typing wait to named private conversations.

    Empty retains the historical all-private behavior for installations that
    already enabled the switch; the rollout sets an explicit allowlist.
    """
    allowed = {item.strip() for item in str(scopes or "").replace("，", ",").split(",")
               if item.strip()}
    return not allowed or "*" in allowed or str(scope or "") in allowed


def observe(*, user_id, group_id, status_text: str, event_time=None,
            now: float | None = None) -> bool:
    """记录输入状态；目前只接受日志已证实的私聊信号。"""
    uid = str(user_id or "").strip()
    if not uid.isascii() or not uid.isdecimal() or len(uid) > 20:
        return False
    try:
        if int(uid) <= 0 or int(group_id or 0) != 0:
            return False
    except (TypeError, ValueError, OverflowError):
        return False
    stamp = time.monotonic() if now is None else float(now)
    try:
        event_stamp = int(event_time or 0)
    except (TypeError, ValueError):
        event_stamp = 0
    text = str(status_text or "").strip()
    is_typing = "正在输入" in text
    with _LOCK:
        for key, (seen_at, _) in list(_TYPING.items()):
            if stamp - seen_at > _TTL_SECONDS:
                _TYPING.pop(key, None)
        previous = _TYPING.get(uid)
        if previous and event_stamp and previous[1] and event_stamp < previous[1]:
            return False
        if is_typing:
            if len(_TYPING) >= _MAX_ENTRIES and uid not in _TYPING:
                oldest = min(_TYPING, key=lambda key: _TYPING[key][0])
                _TYPING.pop(oldest, None)
            _TYPING[uid] = (stamp, event_stamp)
        else:
            _TYPING.pop(uid, None)
    return True


def active(user_id, *, now: float | None = None) -> bool:
    uid = str(user_id or "").strip()
    stamp = time.monotonic() if now is None else float(now)
    with _LOCK:
        item = _TYPING.get(uid)
        if not item:
            return False
        if stamp - item[0] > _TTL_SECONDS:
            _TYPING.pop(uid, None)
            return False
        return True


async def wait_before_reply(user_id, *, enabled: bool, max_delay: float = 2.0) -> float:
    """输入信号有效时最多等数秒，输入结束或 TTL 到期就提前继续。"""
    if not enabled or not active(user_id):
        return 0.0
    try:
        delay = max(0.0, min(3.0, float(max_delay)))
    except (TypeError, ValueError):
        delay = 2.0
    end = time.monotonic() + delay
    started = time.monotonic()
    while active(user_id) and time.monotonic() < end:
        await asyncio.sleep(min(0.25, max(0.0, end - time.monotonic())))
    return round(time.monotonic() - started, 3)


def clear() -> None:
    """仅供隔离测试或进程关闭时清理内存状态。"""
    with _LOCK:
        _TYPING.clear()
