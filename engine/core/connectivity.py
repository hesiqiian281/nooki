"""外部通道连接状态。

控制台会定时读取状态，但状态读取不应该每次都重新探测 DSH、Agent、Codex。
这里把三条通道统一成一个短缓存，并用 single-flight 避免多个浏览器请求同时
启动多个 Codex app-server 或重复打探活请求。
"""
import asyncio
import time

from nonebot.log import logger

from . import codex, config, dsh, tasks, teleagent

_NAMES = ("dsh", "agent", "codex")
_cache: dict[str, dict] = {}
_refresh_task: asyncio.Task | None = None
_refresh_lock = asyncio.Lock()


def _disabled(name: str) -> bool:
    setting = {
        "dsh": "DSH_ENABLED",
        "agent": "TELEAGENT_ENABLED",
        "codex": "CODEX_ENABLED",
    }.get(name)
    return bool(setting) and not bool(getattr(config, setting, False))


def _result(name: str, ok: bool, detail: str, started: float) -> dict:
    detail = str(detail or ("在线" if ok else "连不上"))[:180]
    if _disabled(name):
        state, label = "disabled", "未启用"
    elif ok:
        state, label = "online", detail
    elif "超时" in detail:
        state, label = "timeout", "响应超时"
    else:
        state, label = "offline", "连不上"
    return {
        "state": state,
        "label": label,
        "detail": detail,
        "checked_at": time.time(),
        "latency_ms": round((time.monotonic() - started) * 1000),
    }


async def _probe_one(name: str) -> dict:
    started = time.monotonic()
    if _disabled(name):
        return _result(name, False, "未启用", started)
    try:
        if name == "dsh":
            ok, detail = await asyncio.wait_for(
                dsh.available(), timeout=config.CONNECTIVITY_TIMEOUT_SECONDS)
        elif name == "agent":
            ok, detail = await asyncio.wait_for(
                teleagent.available(), timeout=config.CONNECTIVITY_TIMEOUT_SECONDS)
        elif name == "codex":
            ok, detail = await asyncio.wait_for(
                codex.available(), timeout=config.CONNECTIVITY_TIMEOUT_SECONDS)
        else:  # 防止以后新增名称时静默报错
            return _result(name, False, "未知通道", started)
        return _result(name, bool(ok), detail, started)
    except asyncio.TimeoutError:
        return _result(name, False, "探活超时", started)
    except Exception as e:  # noqa: BLE001
        logger.debug("探测 {} 通道失败: {}", name, e)
        return _result(name, False, str(e), started)


async def _refresh(names: tuple[str, ...]) -> dict[str, dict]:
    global _refresh_task
    async with _refresh_lock:
        rows = await asyncio.gather(*(_probe_one(name) for name in names))
        for name, row in zip(names, rows):
            _cache[name] = row
        return {name: dict(_cache[name]) for name in _NAMES if name in _cache}


def _needs_refresh(names: tuple[str, ...]) -> bool:
    now = time.time()
    return any(now - float((_cache.get(name) or {}).get("checked_at") or 0)
               >= config.CONNECTIVITY_CACHE_SECONDS
               for name in names)


def _current() -> dict[str, dict]:
    out = {}
    for name in _NAMES:
        row = _cache.get(name)
        if row:
            out[name] = dict(row)
        else:
            out[name] = {
                "state": "unknown", "label": "未检测", "detail": "尚未检测",
                "checked_at": 0, "latency_ms": None,
            }
    return out


async def snapshot() -> dict[str, dict]:
    """读取状态；有旧值时立即返回，并在后台刷新，避免页面被探活拖住。"""
    global _refresh_task
    names = _NAMES
    current = _current()
    missing = any(current[name]["state"] == "unknown" for name in names)
    if _needs_refresh(names) and (_refresh_task is None or _refresh_task.done()):
        _refresh_task = tasks.spawn(_refresh(names), kind="connectivity",
                                    title="通道探活", swallow=True)
    if missing and _refresh_task is not None:
        try:
            await _refresh_task
        except Exception as e:  # noqa: BLE001
            logger.debug("首次连接状态刷新失败: {}", e)
    return _current()


async def probe(name: str, force: bool = True) -> dict:
    """单独重测一个通道，供控制台快捷按钮使用。"""
    name = str(name or "").strip().lower()
    if name not in _NAMES:
        return _result(name or "unknown", False, "未知通道", time.monotonic())
    if not force:
        row = _cache.get(name)
        if row and not _needs_refresh((name,)):
            return dict(row)
    await _refresh((name,))
    return dict(_cache[name])


def invalidate() -> None:
    """配置重载后让下一次状态读取重新探活。"""
    _cache.clear()
