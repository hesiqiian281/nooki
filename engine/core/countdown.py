"""倒计时 / 纪念日：把「还有几天」变成随时知道的事。

    倒计时 期末考 2026-01-10      一次性，到那天为止
    纪念日 在一起 2025-09-01      每年重复，还能算「已经多少天」
    生日 03-15                    只给月日就是每年重复

存 data/countdown.json：

    {"id": "c_xxx", "scope": "private:2810690754", "name": "期末考",
     "date": "2026-01-10", "kind": "countdown" | "annual",
     "note": "", "created": 1789..., "updated": 1789...}

**按会话存**（`scope`）：私聊里的倒计时不会跑到群里去。
每次聊天会把最近要到的几条拼进系统提示词（见 context()），
所以问「还有几天考试」她知道答案，也会自己提「快到了」。

为什么不用 reminders：提醒是「到点喊你一声」，这里是「一直知道还剩几天」，
是两种不同的东西，页面上也是分开的两页。
"""
import re
import time
import uuid
from datetime import date, datetime, timedelta

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "countdown.json"
_cache: dict | None = None

MAX_ITEMS = 60
KINDS = ("countdown", "annual")

_RE_FULL = re.compile(r"^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$")
_RE_MD = re.compile(r"^(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$")
_RE_AFTER = re.compile(r"^(\d+)\s*天\s*(?:后|以后|之後)?$")
_REL = {"今天": 0, "明天": 1, "明日": 1, "后天": 2, "後天": 2, "大后天": 3}


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    items = _cache.get("items")
    _cache["items"] = items if isinstance(items, list) else []
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("倒计时保存失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


# --------------------------- 日期解析 ---------------------------
def parse_date(text: str, today: date | None = None) -> tuple:
    """把用户写的日期归一化。

    返回 `(date_str, kind)`：
      "2026-01-10" -> ("2026-01-10", "countdown")   有年份 = 一次性
      "03-15"      -> ("03-15", "annual")           只有月日 = 每年
      "明天" / "3天后" -> 算出具体日期，一次性

    认不出来返回 `(None, None)`。
    """
    raw = (text or "").strip()
    if not raw:
        return None, None
    today = today or date.today()

    if raw in _REL:
        d = today + timedelta(days=_REL[raw])
        return d.isoformat(), "countdown"
    m = _RE_AFTER.match(raw)
    if m:
        d = today + timedelta(days=int(m.group(1)))
        return d.isoformat(), "countdown"

    m = _RE_FULL.match(raw)
    if m:
        try:
            d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None, None
        return d.isoformat(), "countdown"

    m = _RE_MD.match(raw)
    if m:
        mm, dd = int(m.group(1)), int(m.group(2))
        try:
            date(today.year, mm, dd)          # 只校验合法，跨年交给 days_left 算
        except ValueError:
            return None, None
        return "%02d-%02d" % (mm, dd), "annual"
    return None, None


def _next_annual(md: str, today: date) -> date:
    """下一次月日（今年过了就明年）。md 可以是 "MM-DD" 或 "YYYY-MM-DD"。"""
    mm, dd = int(md[-5:-3]), int(md[-2:])
    for year in (today.year, today.year + 1):
        try:
            d = date(year, mm, dd)
        except ValueError:                    # 2-29 之类
            d = date(year, 3, 1)
        if d >= today:
            return d
    return date(today.year + 1, mm, dd)


def days_left(item: dict, today: date | None = None) -> int:
    """还有几天（已经过了就是负数）。

    纪念日算的是**下一次**（今年的那天过了就算明年的），所以不会出现
    「已经过了 N 天」这种让人看不懂的说法 —— 只有一次性的倒计时才可能负数。
    """
    today = today or date.today()
    ds = str(item.get("date") or "")
    if item.get("kind") == "annual":
        if not ds:
            return 0
        return (_next_annual(ds, today) - today).days
    try:
        d = datetime.strptime(ds, "%Y-%m-%d").date()
    except ValueError:
        return 0
    return (d - today).days


def years_to(item: dict, today: date | None = None) -> int | None:
    """下一次纪念日是几周年（没存年份就返回 None）。"""
    today = today or date.today()
    ds = str(item.get("date") or "")
    if item.get("kind") != "annual" or len(ds) < 10:
        return None
    try:
        start = int(ds[:4])
    except ValueError:
        return None
    return _next_annual(ds, today).year - start


def days_since(item: dict, today: date | None = None) -> int | None:
    """纪念日「已经多少天」（没存年份就返回 None）。"""
    today = today or date.today()
    ds = str(item.get("date") or "")
    if item.get("kind") != "annual" or len(ds) < 10:
        return None
    try:
        d = datetime.strptime(ds, "%Y-%m-%d").date()
    except ValueError:
        return None
    return (today - d).days


def describe(item: dict, today: date | None = None) -> str:
    """一句人话。"""
    today = today or date.today()
    left = days_left(item, today)
    name = item.get("name") or "?"
    ds = str(item.get("date") or "")
    if item.get("kind") == "annual":
        since = days_since(item, today)
        if left == 0:
            when = "就是今天！"
        else:
            n = years_to(item, today)
            when = ("还有 " + str(left) + " 天" + (("到 " + str(n) + " 周年") if n else ""))
        if since is not None and since >= 0:
            return name + "：已经 " + str(since) + " 天了，" + when
        return name + "：" + when + ("（每年 " + ds + "）" if len(ds) == 5 else "")
    if left == 0:
        when = "就是今天！"
    elif left > 0:
        when = "还有 " + str(left) + " 天"
    else:
        when = "已经过了 " + str(-left) + " 天"
    return name + "：" + when + ("（" + ds + "）" if ds else "")


# --------------------------- 增删查 ---------------------------
def add(scope: str, name: str, date_text: str, kind: str | None = None,
        note: str = "") -> dict | None:
    """加一条；日期认不出来返回 None（调用方好提示）。"""
    ds, parsed_kind = parse_date(date_text)
    if not ds:
        return None
    name = (name or "").strip()[:24] or "没名字的事"
    kind = kind if kind in KINDS else parsed_kind
    data = _load()
    now = time.time()
    # 同名同会话的就地更新（用户改日期时不该攒出两条）
    for it in data["items"]:
        if it.get("scope") == scope and (it.get("name") or "") == name:
            it.update({"date": ds, "kind": kind, "updated": now})
            if note:
                it["note"] = note[:200]
            _save()
            logger.info("倒计时已更新 [{}] {} {}", scope, name, ds)
            return it
    mine = [i for i in data["items"] if i.get("scope") == scope]
    if len(mine) >= MAX_ITEMS:
        data["items"].remove(min(mine, key=lambda i: i.get("updated") or 0))
    item = {"id": "c_" + uuid.uuid4().hex[:10], "scope": scope, "name": name,
            "date": ds, "kind": kind, "note": (note or "")[:200],
            "created": now, "updated": now}
    data["items"].append(item)
    _save()
    logger.info("倒计时 +1 [{}] {} {}", scope, name, ds)
    return item


def items(scope: str = "") -> list:
    """某个会话的倒计时/纪念日（scope 为空 = 全部）。"""
    out = [i for i in _load()["items"] if not scope or i.get("scope") == scope]
    out.sort(key=lambda i: days_left(i))
    return out


def get(scope: str, keyword: str) -> dict | None:
    kw = (keyword or "").strip()
    if not kw:
        return None
    for i in items(scope):
        if kw in (i.get("name") or ""):
            return i
    return None


def remove(scope: str, keyword: str = "") -> int:
    kw = (keyword or "").strip()
    data = _load()
    keep, n = [], 0
    for i in data["items"]:
        if i.get("scope") != scope:
            keep.append(i)
            continue
        if not kw or kw in (i.get("name") or ""):
            n += 1
            continue
        keep.append(i)
    data["items"] = keep
    if n:
        _save()
        logger.info("倒计时 -{} [{}] {}", n, scope, kw or "全部")
    return n


def delete(item_id: str) -> int:
    """按 id 删一条（控制台列表里的删除按钮用）。"""
    if not item_id:
        return 0
    data = _load()
    before = len(data["items"])
    data["items"] = [i for i in data["items"] if i.get("id") != item_id]
    n = before - len(data["items"])
    if n:
        _save()
        logger.info("倒计时按 id 删除: {}", item_id)
    return n


def upcoming(scope: str, limit: int = 6, horizon: int = 400) -> list:
    """接下来要到的（含刚过去的 7 天内，好让机器人能说「前几天那个」）。"""
    out = [i for i in items(scope) if -7 <= days_left(i) <= horizon]
    return out[:limit]


def context(scope: str) -> str:
    """给系统提示词的块；没有就返回空串。"""
    from . import runtime

    try:
        max_show = max(1, min(30, int(runtime.get_setting("countdown_show", 6) or 6)))
    except (TypeError, ValueError):
        max_show = 6
    picked = upcoming(scope, limit=max_show)
    if not picked:
        return ""
    lines = ["【倒计时 / 纪念日（按会话记的，可以直接用，别反问）】"]
    for i in picked:
        lines.append("- " + describe(i))
    return "\n".join(lines)


def stats(scope: str = "") -> dict:
    out: dict = {}
    for i in _load()["items"]:
        sc = i.get("scope") or "?"
        out[sc] = out.get(sc, 0) + 1
    if scope:
        return {scope: out.get(scope, 0)}
    return out
