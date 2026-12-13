"""跨插件共享的会话状态。

大部分状态仍然是进程内的；附件等待归属例外，写入一个很小的 JSON 文件，
这样机器人在等待窗口内重启时，后续附件不会被错误地交给另一条桥。
"""

import threading
import time

from . import config, jsonstore
from nonebot.log import logger


_WAIT_FILE = config.DATA_DIR / "attachment_waiting.json"
_WAIT_LOCK = threading.RLock()
_WAIT_CACHE = None


def _load_waiting() -> dict:
    global _WAIT_CACHE
    if _WAIT_CACHE is None:
        raw = jsonstore.load(_WAIT_FILE, {})
        _WAIT_CACHE = raw if isinstance(raw, dict) else {}
    return _WAIT_CACHE


def _save_waiting() -> None:
    try:
        with _WAIT_LOCK:
            jsonstore.dump(_WAIT_FILE, _load_waiting(), indent=None)
    except Exception as e:  # noqa: BLE001
        # 等待状态只是路由辅助，保存失败不能让正常聊天中断。
        logger.debug("附件等待状态保存失败: {}", e)


class _WaitingMap(dict):
    """给原有 dict API 加一个轻量持久化钩子。"""

    def __init__(self, name: str):
        self.name = name
        raw = _load_waiting().get(name) or {}
        super().__init__(raw if isinstance(raw, dict) else {})

    def __setitem__(self, key, value):
        super().__setitem__(str(key), float(value))
        _load_waiting()[self.name] = dict(self)
        _save_waiting()

    def pop(self, key, *args):
        out = super().pop(key, *args)
        _load_waiting()[self.name] = dict(self)
        _save_waiting()
        return out

    def clear(self):
        super().clear()
        _load_waiting()[self.name] = {}
        _save_waiting()

# 会话 key -> 是否把回复都用语音念出来
voice_mode: dict = {}

# 会话 key -> 该会话使用的 edge-tts 音色
voice_of: dict = {}

# 会话 key -> 时间戳：这条会话刚发了 DSH 触发词、正在等可能紧跟着发来的附件
dsh_waiting_attach: dict = _WaitingMap("dsh")

# 会话 key -> 时间戳：同上，但等的是「问Agent」（TeleAgent）那条通道的附件
agent_waiting_attach: dict = _WaitingMap("teleagent")

# 会话 key -> 时间戳：同上，但等的是「问Codex」这条本机 Codex 通道的附件
codex_waiting_attach: dict = _WaitingMap("codex")


def reload() -> None:
    """从落盘文件原位恢复等待状态，供备份恢复后的缓存刷新调用。"""
    global _WAIT_CACHE
    with _WAIT_LOCK:
        raw = jsonstore.load(_WAIT_FILE, {})
        _WAIT_CACHE = raw if isinstance(raw, dict) else {}
        for name, waiting in (("dsh", dsh_waiting_attach),
                              ("teleagent", agent_waiting_attach),
                              ("codex", codex_waiting_attach)):
            saved = _WAIT_CACHE.get(name)
            dict.clear(waiting)
            if isinstance(saved, dict):
                dict.update(waiting, saved)


def attachment_waiting_owner(chat_key: str, max_age: float = 300.0) -> str:
    """返回当前正在等附件的通道名，避免 DSH 抢走 Agent/Codex 的补发附件。

    QQ 会把一条带文字的消息拆成“触发词”和“附件”两条事件。三条桥接
    共用同一个消息路由器，因此必须先确定附件属于哪一轮；没有等待者时
    返回空串，保留 DSH 作为“先发附件、后发触发词”的兼容入口。
    """
    now = time.time()
    candidates = []
    for name, waiting in (
        ("dsh", dsh_waiting_attach),
        ("teleagent", agent_waiting_attach),
        ("codex", codex_waiting_attach),
    ):
        try:
            ts = float(waiting.get(chat_key, 0) or 0)
        except (TypeError, ValueError):
            continue
        if ts > 0 and 0 <= now - ts < max_age:
            candidates.append((ts, name))
    if not candidates:
        return ""
    return max(candidates)[1]

# 会话 key -> (时间戳, 解析好的时间)：这句提醒只说了时间、还没说提醒什么，
# 先存着，等下一句补上事项再合成一条（见 plugins/reminder_cmd.py）。
# 有它才能支持「下午2点10分提醒我」→「提醒我去开会」这种拆成两轮的说法。
reminder_pending: dict = {}

# 会话 key -> (时间戳, 转发记录文本)：刚读过一段聊天记录，
# 紧接着的追问（「看得见吗」）拿它当上下文，不然会答得驴唇不对马嘴
recent_forward: dict = {}

# 群聊最近一次明确由本机接住的话题：group_id -> {ts, text, user_id}。
# 只用于短时间内判断「@其他人后是否其实是在续接本机话题」，不持久化。
group_focus: dict = {}
