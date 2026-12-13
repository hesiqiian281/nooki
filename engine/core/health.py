"""功能健康统计 + 错误号。

**为什么要有这个**：2026-09-11 一天里连出三个「静默失效」型 bug ——
`stop_propagation` 调错、动作标记派发查错字典、整理门槛两处不一致。
它们都不报错、界面正常、只是那件事**永远不生效**，全靠事后翻日志才发现。

所以两件事：

1. **错误号**：功能抛异常时给用户一句人话 + 一个短号（如 `a3f2`），
   完整堆栈带这个号写进日志。用户回一句「错误 a3f2」就能直接定位。
2. **计数器**：每个功能记「成功多少次 / 出错多少次 / 最后错在哪」。
   某个功能**成功数长期是 0 而别人在涨**，就是静默失效的信号 —— 控制台一眼可见。

统计落盘在 data/health.json，重启不清零（否则刚好重启就看不出问题了）。
"""
import atexit
import copy
import threading
import time
import uuid

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "health.json"

# 每个功能最多留这么多条最近的记录
_RECENT_MAX = 20
# 只保留最近这些天（按天滚动）
_KEEP_DAYS = 14

_cache: dict | None = None
_SAVE_LOCK = threading.RLock()
_SAVE_TIMER: threading.Timer | None = None
_SAVE_PENDING = False
_SAVE_DELAY = 1.5


def reload() -> None:
    """备份恢复后重新读取健康统计。"""
    global _cache
    prepare_restore()
    _cache = None


def prepare_restore() -> None:
    """停止尚未完成的延迟写盘，避免恢复文件随后被旧缓存覆盖。"""
    global _SAVE_TIMER, _SAVE_PENDING
    timer = _SAVE_TIMER
    if timer is not None and timer is not threading.current_thread():
        timer.cancel()
        timer.join(timeout=2.0)
    with _SAVE_LOCK:
        _SAVE_TIMER = None
        _SAVE_PENDING = False


def _load() -> dict:
    global _cache
    if _cache is not None:
        return _cache
    raw = jsonstore.load(FILE, {})
    _cache = raw if isinstance(raw, dict) else {}
    return _cache


def _write_now() -> None:
    """把当前快照写入磁盘；真正的写入只在后台定时器/flush 中发生。"""
    global _SAVE_PENDING
    with _SAVE_LOCK:
        if not _SAVE_PENDING:
            return
        data = copy.deepcopy(_load())
        _SAVE_PENDING = False
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, data, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("健康统计保存失败: {}", e)
        with _SAVE_LOCK:
            _SAVE_PENDING = True


def _deferred_save() -> None:
    global _SAVE_TIMER
    _write_now()
    with _SAVE_LOCK:
        _SAVE_TIMER = None
        # 写盘期间如果又有记录，重新安排一次，不阻塞事件循环。
        if _SAVE_PENDING:
            _schedule_save_locked()


def _schedule_save_locked() -> None:
    global _SAVE_TIMER
    if _SAVE_TIMER is None:
        _SAVE_TIMER = threading.Timer(_SAVE_DELAY, _deferred_save)
        _SAVE_TIMER.daemon = True
        _SAVE_TIMER.start()


def _save() -> None:
    """标记脏数据并合并短时间内的多次写入。"""
    global _SAVE_PENDING
    with _SAVE_LOCK:
        _SAVE_PENDING = True
        _schedule_save_locked()


def flush() -> None:
    """等待健康统计落盘；用于关机、恢复和控制台读取前的确定性刷新。"""
    timer = _SAVE_TIMER
    if timer is not None and timer is not threading.current_thread():
        timer.join(timeout=3.0)
    if _SAVE_PENDING:
        _write_now()


atexit.register(flush)


def _slot(name: str) -> dict:
    data = _load()
    s = data.get(name)
    if not isinstance(s, dict):
        s = {}
        data[name] = s
    s.setdefault("ok", 0)
    s.setdefault("err", 0)
    s.setdefault("days", {})          # {"2026-09-11": {"ok": n, "err": m}}
    s.setdefault("last_ok", 0)
    s.setdefault("last_err", "")
    s.setdefault("recent", [])        # 最近的错误：{id, time, text}
    return s


def _today() -> str:
    return time.strftime("%Y-%m-%d")


def _bump(name: str, field: str) -> None:
    s = _slot(name)
    s[field] = int(s.get(field) or 0) + 1
    day = s["days"].setdefault(_today(), {"ok": 0, "err": 0})
    day[field] = int(day.get(field) or 0) + 1
    # 滚掉太老的
    for k in sorted(s["days"])[:-_KEEP_DAYS]:
        s["days"].pop(k, None)


def record_ok(name: str) -> None:
    with _SAVE_LOCK:
        _bump(name, "ok")
        s = _slot(name)
        s["last_ok"] = time.time()
    _save()


def new_error_id() -> str:
    return uuid.uuid4().hex[:4]


def record_error(name: str, error_id: str, text: str) -> None:
    """记一次出错。text 一般给 type(e).__name__ + 摘要。"""
    with _SAVE_LOCK:
        _bump(name, "err")
        s = _slot(name)
        s["last_err"] = (text or "")[:300]
        recent = s.setdefault("recent", [])
        recent.append({"id": error_id, "time": time.time(), "text": (text or "")[:300]})
        del recent[:-_RECENT_MAX]
    _save()


def snapshot() -> list:
    """给控制台：每个功能的成功/出错数，按「出错多的、没成功过的」排前面。"""
    flush()
    with _SAVE_LOCK:
        data = copy.deepcopy(_load())
    day = _today()
    out = []
    for name, s in data.items():
        d = (s.get("days") or {}).get(day) or {}
        out.append({
            "feature": name,
            "ok_total": int(s.get("ok") or 0),
            "err_total": int(s.get("err") or 0),
            "ok_today": int(d.get("ok") or 0),
            "err_today": int(d.get("err") or 0),
            "last_ok": s.get("last_ok") or 0,
            "last_err": s.get("last_err") or "",
            "recent": (s.get("recent") or [])[-5:],
        })
    # 出错多的、以及「用得多但从没成功过」的排前面
    out.sort(key=lambda r: (-r["err_today"], 0 if (r["ok_today"] == 0 and r["err_today"] > 0) else 1,
                            -r["ok_today"]))
    return out


def reset(name: str = "") -> None:
    with _SAVE_LOCK:
        data = _load()
        if name:
            data.pop(name, None)
        else:
            data.clear()
    _save()
