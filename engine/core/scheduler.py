"""共享调度器 —— 别再让每个插件自己写 while True。

以前 daily / reminder / proactive 各自造了一遍「启动后等一会 + while True +
sleep + on_startup + create_task」，这里统一掉。

功能文件里直接声明：

    from core import scheduler
    scheduler.every(20, check_reminders)          # 每 20 秒
    scheduler.daily("07:30", send_brief)          # 每天 7:30
    scheduler.once_in(300, warmup)                # 启动 5 分钟后跑一次

所有任务都吞异常单次失败不影响循环，出问题看日志。
"""
import asyncio
from datetime import datetime, timedelta
from typing import Callable

from nonebot import get_driver
from nonebot.log import logger

from . import tasks

# (名称, 类型, 参数, 函数)
_JOBS: list = []
_started = False


def every(seconds: float, fn: Callable, *, delay: float = 0.0, name: str = "") -> None:
    """每 seconds 秒跑一次；delay 是启动后先等多久再开始。"""
    _JOBS.append((name or getattr(fn, "__name__", "job"), "every",
                  {"seconds": float(seconds), "delay": float(delay)}, fn))


def daily(hhmm, fn: Callable, *, name: str = "") -> None:
    """每天 hhmm（如 "07:30"）跑一次。

    hhmm 也可以传**函数**（返回 "07:30"）—— 那样每轮都重新读，
    在控制台改了时间**不用重启**。
    传字符串的话时间是注册时定死的，改了配置得重启才生效（容易踩）。
    """
    _JOBS.append((name or getattr(fn, "__name__", "job"), "daily",
                  {"hhmm": hhmm}, fn))


def once_in(seconds: float, fn: Callable, *, name: str = "") -> None:
    """启动 seconds 秒后跑一次。"""
    _JOBS.append((name or getattr(fn, "__name__", "job"), "once",
                  {"seconds": float(seconds)}, fn))


def _parse_hhmm(hhmm: str):
    """解析合法时间；配置错误只让本轮跳过，不得杀死调度循环。"""
    raw = str(hhmm or "").strip()
    h, sep, m = raw.partition(":")
    if not sep or not h.isdigit() or not m.isdigit():
        return None
    hour, minute = int(h), int(m)
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return hour, minute


async def _guard(name: str, fn: Callable) -> None:
    try:
        res = fn()
        if asyncio.iscoroutine(res):
            await res
    except asyncio.CancelledError:
        raise
    except Exception as e:  # noqa: BLE001
        logger.exception("定时任务 {} 出错: {}", name, e)


async def _run_every(name: str, seconds: float, delay: float, fn: Callable) -> None:
    if delay:
        await asyncio.sleep(delay)
    while True:
        await _guard(name, fn)
        await asyncio.sleep(seconds)


async def _run_daily(name: str, hhmm, fn: Callable) -> None:
    fired_on = None
    invalid_logged = None
    await asyncio.sleep(20)  # 启动后先让别的初始化完
    while True:
        # 每轮重新取时间：给的是函数就现调（控制台改了立刻生效），给的是字符串就用它
        try:
            raw_hhmm = hhmm() if callable(hhmm) else hhmm
            parsed = _parse_hhmm(raw_hhmm)
        except Exception as e:  # noqa: BLE001
            raw_hhmm = "<读取失败>"
            parsed = None
            logger.warning("定时任务 {} 读取时间失败：{}", name, e)
        if parsed is None:
            marker = str(raw_hhmm)
            if marker != invalid_logged:
                invalid_logged = marker
                logger.warning("定时任务 {} 的时间无效：{}，本轮跳过", name, marker)
            await asyncio.sleep(20)
            continue
        invalid_logged = None
        h, m = parsed
        now = datetime.now()
        today = now.date()
        scheduled = now.replace(hour=h, minute=m, second=0, microsecond=0)
        due = now >= scheduled and now - scheduled <= timedelta(minutes=2)
        if fired_on != today and due:
            fired_on = today
            await _guard(name, fn)
        await asyncio.sleep(20)


async def _run_once(name: str, seconds: float, fn: Callable) -> None:
    await asyncio.sleep(seconds)
    await _guard(name, fn)


def jobs() -> list:
    return [(n, k) for n, k, _, _ in _JOBS]


def start() -> int:
    """把所有任务挂起来（bot.py 里 on_startup 调用）。返回任务数。"""
    global _started
    if _started:
        return 0
    _started = True
    for name, kind, opt, fn in _JOBS:
        if kind == "every":
            coro = _run_every(name, opt["seconds"], opt["delay"], fn)
        elif kind == "daily":
            coro = _run_daily(name, opt["hhmm"], fn)
        else:
            coro = _run_once(name, opt["seconds"], fn)
        tasks.spawn(coro, kind="scheduler", title=name, scope="定时任务")
    if _JOBS:
        logger.info("调度器已启动 {} 个定时任务: {}", len(_JOBS), [n for n, _ in jobs()])
    return len(_JOBS)


def install() -> None:
    """注册到 NoneBot 启动钩子（bot.py 里调一次即可）。"""
    driver = get_driver()

    @driver.on_startup
    async def _start_scheduler() -> None:
        start()
