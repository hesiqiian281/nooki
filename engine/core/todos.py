"""待办清单：记、查、完成、删。

    记个待办：周五交课表作业
    我的待办
    完成 课表
    删除待办 课表

存 data/todos.json，早报里会带上没做完的。
"""
import re
import time
import uuid
from datetime import datetime, timedelta

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "todos.json"
_cache = None


def reload() -> None:
    """备份恢复后重新读取待办。"""
    global _cache
    _cache = None

_DUE_RE = re.compile(r"(?:截止|ddl|deadline)?\s*(今天|明天|后天|周[一二三四五六日天]|\d{1,2}[/-]\d{1,2})\s*")


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("items", [])
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:
        logger.warning("待办保存失败: {}", e)


def parse_due(text: str, now=None) -> str:
    """从文字里认出截止日，返回 YYYY-MM-DD；认不出返回空串。"""
    now = now or datetime.now()
    m = _DUE_RE.search(text or "")
    if not m:
        return ""
    w = m.group(1)
    days = {"今天": 0, "明天": 1, "后天": 2}
    if w in days:
        return (now + timedelta(days=days[w])).strftime("%Y-%m-%d")
    if w.startswith("周"):
        idx = "一二三四五六日".find(w[1])
        if idx >= 0:
            delta = (idx - now.weekday()) % 7
            if delta == 0:
                delta = 7
            return (now + timedelta(days=delta)).strftime("%Y-%m-%d")
    mm = re.match(r"(\d{1,2})[/-](\d{1,2})", w)
    if mm:
        return "%04d-%02d-%02d" % (now.year, int(mm.group(1)), int(mm.group(2)))
    return ""


def add(scope: str, text: str, due: str = "") -> dict:
    item = {
        "id": "t_" + uuid.uuid4().hex[:10],
        "scope": scope,
        "text": (text or "").strip()[:160],
        "due": due,
        "created": time.time(),
        "done": False,
        "doneAt": 0,
    }
    _load()["items"].append(item)
    _save()
    return item


def items(scope: str = "", include_done: bool = False) -> list:
    out = []
    for i in _load()["items"]:
        if scope and i.get("scope") != scope:
            continue
        if not include_done and i.get("done"):
            continue
        out.append(i)
    out.sort(key=lambda i: (i.get("due") or "9999", i.get("created") or 0))
    return out


def _match(item: dict, kw: str) -> bool:
    return not kw or kw in (item.get("text") or "")


def finish(scope: str, keyword: str) -> int:
    n = 0
    for i in _load()["items"]:
        if i.get("scope") == scope and not i.get("done") and _match(i, keyword):
            i["done"] = True
            i["doneAt"] = time.time()
            n += 1
    if n:
        _save()
    return n


def remove(scope: str, keyword: str) -> int:
    data = _load()
    before = len(data["items"])
    data["items"] = [i for i in data["items"]
                     if not (i.get("scope") == scope and _match(i, keyword))]
    n = before - len(data["items"])
    if n:
        _save()
    return n


def days_left(item: dict) -> str:
    due = item.get("due") or ""
    if not due:
        return ""
    try:
        d = datetime.strptime(due, "%Y-%m-%d").date()
    except Exception:
        return ""
    left = (d - datetime.now().date()).days
    if left < 0:
        return "已过期 " + str(-left) + " 天"
    if left == 0:
        return "今天截止"
    if left == 1:
        return "明天截止"
    return "还有 " + str(left) + " 天"
