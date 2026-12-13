"""统一的后台任务登记器。

插件仍然可以自己决定任务的业务逻辑，但所有「不应该阻塞当前消息」的
协程都通过这里创建。这样控制台能回答三个很实际的问题：现在有什么在
跑、跑了多久、上一次为什么失败。

这是第一步的轻量实现：状态保存在进程内，重启后不伪造旧任务；需要持久
化的业务结果仍由各插件自己的日志/数据文件负责。
"""
from __future__ import annotations

import asyncio
import time
import uuid
from collections import deque
from collections.abc import Awaitable
from typing import TypeVar

from nonebot.log import logger

T = TypeVar("T")
_ACTIVE: dict[str, dict] = {}
_RECENT: deque[dict] = deque(maxlen=80)
_TASKS: set[asyncio.Task] = set()


def _short(value, limit: int = 180) -> str:
    return str(value or "").replace("\r", " ").replace("\n", " ")[:limit]


def spawn(
    awaitable: Awaitable[T],
    *,
    kind: str,
    title: str = "",
    scope: str = "",
    timeout: float | None = None,
    swallow: bool = False,
) -> asyncio.Task[T]:
    """登记并启动一个后台任务。

    ``swallow=True`` 适合压缩、探活、预热等后台辅助任务；业务任务默认
    继续把异常交给调用方处理，避免悄悄改变原有行为。
    """
    task_id = uuid.uuid4().hex[:10]
    now = time.time()
    row = {
        "id": task_id,
        "kind": _short(kind, 50),
        "title": _short(title or kind, 100),
        "scope": _short(scope, 100),
        "status": "running",
        "started": now,
        "finished": 0,
        "elapsed": 0,
        "error": "",
    }
    _ACTIVE[task_id] = row
    consumed = False

    async def _run() -> T | None:
        nonlocal consumed
        try:
            # 标记 awaitable 已经交给事件循环；如果外层 task 在这里之前就
            # 被取消，done callback 会负责关闭它，避免 coroutine 警告。
            consumed = True
            if timeout is None or timeout <= 0:
                result = await awaitable
            else:
                result = await asyncio.wait_for(awaitable, timeout=float(timeout))
            row["status"] = "success"
            return result
        except asyncio.CancelledError:
            row["status"] = "cancelled"
            raise
        except asyncio.TimeoutError:
            row["status"] = "timeout"
            row["error"] = f"任务超过 {int(timeout or 0)} 秒"
            if swallow:
                logger.warning("后台任务超时 [{}] {}", task_id, row["title"])
                return None
            raise
        except Exception as exc:
            row["status"] = "error"
            row["error"] = _short(type(exc).__name__ + ": " + str(exc))
            if swallow:
                logger.exception("后台任务失败 [{}] {}: {}", task_id, row["title"], exc)
                return None
            raise
        finally:
            row["finished"] = time.time()
            row["elapsed"] = round(row["finished"] - row["started"], 3)
            _ACTIVE.pop(task_id, None)
            _RECENT.appendleft(dict(row))

    task = asyncio.create_task(_run(), name=f"qqbot:{row['kind']}")
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)

    def _close_unstarted(done) -> None:
        if consumed:
            return
        close = getattr(awaitable, "close", None)
        if callable(close):
            close()
        row["status"] = "cancelled"
        row["finished"] = time.time()
        row["elapsed"] = round(row["finished"] - row["started"], 3)
        _ACTIVE.pop(task_id, None)
        _RECENT.appendleft(dict(row))

    task.add_done_callback(_close_unstarted)
    return task


def snapshot() -> dict:
    """返回给控制台的任务快照。"""
    active = [dict(x) for x in _ACTIVE.values()]
    active.sort(key=lambda x: x.get("started") or 0, reverse=True)
    return {"active": active, "recent": list(_RECENT)[:30]}


async def shutdown() -> None:
    """机器人退出时取消仍在运行的后台任务，避免留下幽灵协程。"""
    tasks = [t for t in asyncio.all_tasks() if t is not asyncio.current_task()
             and t.get_name().startswith("qqbot:")]
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
