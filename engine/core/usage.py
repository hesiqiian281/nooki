"""API 额度统计：今天调了多少次、烧了多少 token。

以前 `deepseek._post()` 拿到响应后把 `usage` 直接扔了 —— 用户问「今天花了多少」
完全答不上来，也没法在超额时做降级（用户担心过「群人多比较费额度」）。

存 data/usage.json，按天滚动（只留最近 30 天）：

    {"days": {"2026-09-11": {"calls": 42, "prompt": 12345, "completion": 6789,
                             "by_model": {"deepseek-v4-flash": {...}}}}}
"""
import time

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "usage.json"
_KEEP_DAYS = 30
_cache: dict | None = None
_warned = False          # 超额只提醒一次，别每条消息都念


def reload() -> None:
    """备份恢复后重新读取额度统计。"""
    global _cache, _warned
    _cache = None
    _warned = False


def _load() -> dict:
    global _cache
    if _cache is not None:
        return _cache
    raw = jsonstore.load(FILE, {})
    _cache = raw if isinstance(raw, dict) else {}
    _cache.setdefault("days", {})
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _cache, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("额度统计保存失败: {}", e)


def _today() -> str:
    return time.strftime("%Y-%m-%d")


def record(model: str, usage: dict | None) -> None:
    """记一次调用。usage 是接口返回的 token 用量，缺了也要记「调用次数」。"""
    data = _load()
    day = data["days"].setdefault(_today(), {"calls": 0, "prompt": 0, "completion": 0,
                                             "by_model": {}})
    day["calls"] = int(day.get("calls") or 0) + 1
    u = usage or {}
    p = int(u.get("prompt_tokens") or 0)
    c = int(u.get("completion_tokens") or 0)
    day["prompt"] = int(day.get("prompt") or 0) + p
    day["completion"] = int(day.get("completion") or 0) + c
    m = day.setdefault("by_model", {}).setdefault(model or "?", {"calls": 0, "prompt": 0,
                                                                "completion": 0})
    m["calls"] += 1
    m["prompt"] += p
    m["completion"] += c
    # 滚掉太老的
    for k in sorted(data["days"])[:-_KEEP_DAYS]:
        data["days"].pop(k, None)
    _save()


def today() -> dict:
    d = (_load()["days"].get(_today()) or {})
    return {
        "calls": int(d.get("calls") or 0),
        "prompt": int(d.get("prompt") or 0),
        "completion": int(d.get("completion") or 0),
        "total": int(d.get("prompt") or 0) + int(d.get("completion") or 0),
        "by_model": d.get("by_model") or {},
    }


def month_to_date() -> dict:
    """只合计当前月仍在 30 天保留窗口内的模型用量。"""
    def count(value) -> int:
        try:
            return max(0, int(value or 0))
        except (TypeError, ValueError, OverflowError):
            return 0

    prefix = time.strftime("%Y-%m-")
    total = {"calls": 0, "prompt": 0, "completion": 0, "by_model": {}}
    for day, row in (_load().get("days") or {}).items():
        if not str(day).startswith(prefix) or not isinstance(row, dict):
            continue
        for field in ("calls", "prompt", "completion"):
            total[field] += count(row.get(field))
        models = row.get("by_model") or {}
        if not isinstance(models, dict):
            continue
        for name, model in models.items():
            if not isinstance(model, dict):
                continue
            target = total["by_model"].setdefault(name, {"calls": 0, "prompt": 0,
                                                           "completion": 0})
            for field in ("calls", "prompt", "completion"):
                target[field] += count(model.get(field))
    total["total"] = total["prompt"] + total["completion"]
    return total


def recent(days: int = 7) -> list:
    data = _load()["days"]
    out = []
    for k in sorted(data)[-days:]:
        d = data[k]
        out.append({"day": k, "calls": int(d.get("calls") or 0),
                    "total": int(d.get("prompt") or 0) + int(d.get("completion") or 0)})
    return out


def budget() -> int:
    """每日 token 上限；0 = 不限。"""
    return int(getattr(config, "DAILY_TOKEN_BUDGET", 0) or 0)


def over_budget() -> bool:
    """今天是不是已经超预算了。"""
    b = budget()
    return bool(b) and today()["total"] >= b


def should_warn() -> bool:
    """超额后第一次调用返回 True（用来只提醒一次）。"""
    global _warned
    if not over_budget():
        _warned = False
        return False
    if _warned:
        return False
    _warned = True
    return True


def reset() -> None:
    global _cache
    _cache = None
    _save()
