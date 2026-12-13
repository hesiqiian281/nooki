"""看门狗留下的便条：它重启过我，我起来得跟你说一声。

为什么要这个：`tools/watchdog.ps1` 发现机器人挂了会自动把它拉起来 ——
但**重启本身是看不见的**。你可能好几天后才发现"哦，它半夜崩过"，
中间丢掉的消息、没跑成的定时任务都无从追查。

所以看门狗拉起成功后会写一张便条（`logs/watchdog_restart.json`），
机器人下次启动读到它，就主动发一条私聊告诉管理员：
「我刚被看门狗拉起来过一次（03:14 挂的）」。

⚠️ 便条**只报一次**（报完就删）—— 不然每次重启都翻旧账，
用户会被"我重启过"刷屏。
"""
import json
import os
import time
from datetime import datetime
from pathlib import Path

from nonebot.log import logger

from . import config

FILE = Path(os.getenv("BOT_LOG_DIR") or config.PROJECT_ROOT / "logs") / "watchdog_restart.json"
MAX_AGE_H = 24          # 超过一天的旧便条就不报了（早过时了）


def read_notice(now: float | None = None) -> dict | None:
    """读便条。太旧、读不出、没有 → 返回 None。"""
    try:
        if not FILE.exists():
            return None
        d = json.loads(FILE.read_text(encoding="utf-8"))
        if not isinstance(d, dict):
            return None
        now = now if now is not None else time.time()
        ts = float(d.get("ts") or 0)
        if not ts or (now - ts) > MAX_AGE_H * 3600:
            return None
        return d
    except Exception as e:  # noqa: BLE001
        logger.debug("读看门狗便条失败: {}", e)
        return None


def clear_notice() -> None:
    try:
        FILE.unlink()
    except FileNotFoundError:
        pass
    except OSError as e:
        logger.debug("删看门狗便条失败: {}", e)


def notice_text(n: dict) -> str:
    """把它变成一句人话。"""
    if not n:
        return ""
    when = str(n.get("at") or "?")
    n_times = int(n.get("restarts") or 0)
    if n.get("failed"):
        return ("⚠️ 我刚刚被看门狗重启过，但**没起来成功** —— 现在是手动启动的。\n"
                "出事的时刻：" + when + "\n"
                "要不要看一眼 logs\\bot.log？")
    line = "🔄 我刚被看门狗自动拉起过一次（它发现我没响应）。\n出事时刻：" + when
    if n_times > 1:
        line += "\n（这是第 " + str(n_times) + " 次了 —— 频繁重启的话值得查一下日志）"
    line += "\n（如果你当时什么都没做，那多半是崩了一次，日志在 logs\\bot.log）"
    return line


def stamp(text_time: str = "") -> dict:
    """给测试/手动造的便条用。"""
    return {"at": text_time or datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "ts": time.time(), "restarts": 1}
