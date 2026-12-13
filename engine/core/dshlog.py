"""DSH 任务流水账：谁在什么时候让它干了什么、成没成、花了多久。

**为什么要单独记**：`core/dsh.py` 的 `pending()` 是「结果还没送达」的补发名单 ——
正常发完就清了，所以拿它统计「今天跑了几次」永远是 0。
用户在日报里看到「DSH：今天没跑任务」就是这个原因（他明明跑了一堆）。

这里记的是**每跑一次就写一条**（成功/失败/中断都记），所以：
- 日报能说清「今天跑了 N 次、最后一次结果开头是什么」
- 控制台「问DSH」页能列出最近几次
- 出问题时能回头查「那次到底跑没跑、跑了多久」

顺手也存「正在跑」的会话（进程内，重启丢了没关系 —— 重启后任务本来就断了）。
文件只留最近 MAX_KEEP 条，别无限长。

**kind 字段**：`问DSH` 和 `问Agent`（TeleAgent）共用这本账，用 kind 区分
（`"dsh"` / `"teleagent"`）。**所有查询默认只看 dsh** —— 老数据没有这个字段，
读的时候一律按 "dsh" 兜底，所以日报/控制台的既有数字一个都不会变。
"""
import time
from datetime import datetime

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "dsh_log.json"
MAX_KEEP = 500          # 只留最近 500 条
DEFAULT_KIND = "dsh"

_cache = None
# 正在跑的："<kind>:<scope>" -> {"kind","scope","started","preview"}
_running: dict = {}


def _kind_of(item) -> str:
    """老记录里没有 kind 字段 —— 一律当 dsh，不然日报会突然显示 0 次。"""
    return str((item or {}).get("kind") or DEFAULT_KIND)


def _rk(kind: str, scope: str) -> str:
    return str(kind or DEFAULT_KIND) + ":" + str(scope)


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {"items": []})
        _cache = raw if isinstance(raw, dict) else {"items": []}
    _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    d = _load()
    items = d["items"][-MAX_KEEP:]
    d["items"] = items
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, d, indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("DSH 流水账写不进去: {}", e)


def reload() -> None:
    """恢复备份之后要清缓存（不然还看旧数据）。"""
    global _cache
    _cache = None


# ---------- 正在跑 ----------

def mark_running(chat_key: str, preview: str = "", kind: str = DEFAULT_KIND) -> None:
    _running[_rk(kind, chat_key)] = {"kind": kind or DEFAULT_KIND, "scope": chat_key,
                                     "started": time.time(),
                                     "preview": (preview or "")[:120]}


def clear_running(chat_key: str, kind: str = DEFAULT_KIND) -> None:
    _running.pop(_rk(kind, chat_key), None)


def running(kind: str = DEFAULT_KIND) -> list:
    """[(chat_key, 已跑秒数, 预览)]，按开始时间排。kind="" 表示不过滤。"""
    now = time.time()
    out = []
    for v in _running.values():
        if kind and v.get("kind") != kind:
            continue
        out.append((v.get("scope", ""), int(now - v.get("started", now)),
                    v.get("preview", "")))
    return sorted(out, key=lambda x: -x[1])


# ---------- 记账 ----------

def record(chat_key: str, prompt: str = "", ok: bool = True, elapsed: float = 0.0,
           chars: int = 0, head: str = "", error: str = "",
           kind: str = DEFAULT_KIND) -> dict:
    """记一条。返回记下的这条（方便调用方日志用）。"""
    item = {
        "ts": time.time(),
        "when": datetime.now().strftime("%m-%d %H:%M"),
        "scope": chat_key,
        "kind": kind or DEFAULT_KIND,
        "prompt": (prompt or "").replace("\n", " ")[:160],
        "ok": bool(ok),
        "elapsed": round(float(elapsed or 0), 1),
        "chars": int(chars or 0),
        "head": (head or "").replace("\n", " ")[:120],
        "error": (error or "")[:200],
    }
    d = _load()
    d["items"].append(item)
    _save()
    return item


def items(scope: str = "", kind: str = DEFAULT_KIND) -> list:
    """全部记录（新→旧）。传 scope 只看这个会话，传 kind 只看这条通道。"""
    out = [i for i in _load()["items"]
           if (not scope or i.get("scope") == scope)
           and (not kind or _kind_of(i) == kind)]
    return list(reversed(out))


def since(start: float, scope: str = "", kind: str = DEFAULT_KIND) -> list:
    return [i for i in items(scope, kind) if float(i.get("ts") or 0) >= start]


def today(scope: str = "", now: float | None = None, kind: str = DEFAULT_KIND) -> list:
    """今天 0 点以后的记录。"""
    now = now if now is not None else time.time()
    lt = time.localtime(now)
    start = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
    return since(start, scope, kind)


def summary(scope: str = "", now: float | None = None, kind: str = DEFAULT_KIND) -> dict:
    """今天跑了多少次、成功几次、最近一次是什么。给日报和控制台用。"""
    todays = today(scope, now, kind)
    ok = sum(1 for i in todays if i.get("ok"))
    last = todays[0] if todays else None
    return {
        "runs": len(todays),
        "ok": ok,
        "failed": len(todays) - ok,
        "last": last,
        "last_head": (last or {}).get("head") or "",
        "last_prompt": (last or {}).get("prompt") or "",
        "total": len(items(scope, kind)),
    }
