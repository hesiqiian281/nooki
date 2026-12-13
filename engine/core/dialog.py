"""对话公共查询层。

聊天插件负责接入 QQ 和生成回复；主动功能、关心功能和控制台只应通过这里
读取最近对话与活跃时间，避免它们反向依赖一个具体插件造成循环依赖。
"""
from . import chatlog

_ACTIVE: dict[str, float] = {}


def recent(scope: str, limit: int = 6) -> list:
    """返回最近对话；失败时由调用方决定是否使用兜底。"""
    return chatlog.recent(scope, limit)


def safe_recent(scope: str, limit: int = 6) -> list:
    try:
        return recent(scope, limit)
    except Exception:  # noqa: BLE001
        return []


def mark_active(scope: str, ts: float) -> None:
    """记录最后收到消息的时间。"""
    _ACTIVE[scope] = float(ts)


def last_active(scope: str) -> float:
    return float(_ACTIVE.get(scope, 0.0))
