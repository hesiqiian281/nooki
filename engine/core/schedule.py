"""作息时间解析与空闲判断。

用来支持「主动冒泡」：知道用户什么时候上班/上课，就只在他空闲的时候随机搭话。

支持的说法（随便写，能认出时间段的都行）：
    9:00-18:00
    9点到18点
    工作日 9:00-12:00 14:00-18:00
    周一到周五 8:30-17:30，周末有空
    每天 22:00-次日7:00 睡觉

解析结果：
    {
      "windows": [{"days": [0,1,2,3,4], "start": 540, "end": 1080, "label": "上班"}],
      "note": "原始说法",
    }
days: 0=周一 ... 6=周日；start/end 是「当天第几分钟」。
"""
import json
import re
import threading
from datetime import datetime

from nonebot.log import logger

from . import config

_STORE_LOCK = threading.RLock()
_STORE_CACHE: dict[str, tuple[tuple[int, int], dict]] = {}


def _read_schedule_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_schedule_store(path=None) -> dict:
    """Read the shared schedule JSON once per file version, not on each chat turn."""
    store_path = (path or (config.DATA_DIR / "proactive.json")).resolve()
    try:
        stat = store_path.stat()
        stamp = (int(stat.st_mtime_ns), int(stat.st_size))
    except FileNotFoundError:
        return {}
    except OSError as exc:
        logger.warning("读取课表文件状态失败，将在下次调用重试：{} ({})",
                       store_path.name, type(exc).__name__)
        return {}

    cache_key = str(store_path)
    with _STORE_LOCK:
        cached = _STORE_CACHE.get(cache_key)
        if cached and cached[0] == stamp:
            return cached[1]
        try:
            value = _read_schedule_json(store_path)
        except (OSError, ValueError, TypeError) as exc:
            logger.warning("读取课表失败，将在下次调用重试：{} ({})",
                           store_path.name, type(exc).__name__)
            return {}
        if not isinstance(value, dict):
            logger.warning("课表文件根节点不是对象，将在下次调用重试：{}", store_path.name)
            return {}
        _STORE_CACHE[cache_key] = (stamp, value)
        return value


def reload() -> None:
    """Clear schedule snapshots after data-directory restore or relocation."""
    with _STORE_LOCK:
        _STORE_CACHE.clear()


def schedule_for_user(user_id: str, path=None) -> dict:
    schedules = load_schedule_store(path).get("schedules") or {}
    result = schedules.get(str(user_id)) if isinstance(schedules, dict) else None
    return result if isinstance(result, dict) else {}

# 9:00-18:00 / 9点-18点 / 9点30到18点
_RANGE = re.compile(
    r"(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(\d{1,2})?分?)"
    r"\s*(?:[-~～—]|到|至|至到)\s*"
    r"(?:次日|第二天|明早|次日早上)?\s*"
    r"(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(\d{1,2})?分?)"
)
_WEEKDAY_NUM = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}
ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]


def _minutes(h: str, m: str | None, m2: str | None) -> int:
    hour = int(h) % 24
    minute = int(m or m2 or 0) % 60
    return hour * 60 + minute


def _days_from(text: str) -> list:
    """从文本里认出涉及星期几；认不出就返回全周。"""
    t = text or ""
    days = set()
    # 周一到周五 / 周一至周五 / 周一-周五
    for a, b in re.findall(r"周([一二三四五六日天])\s*(?:到|至|-|~|～)\s*周?([一二三四五六日天])", t):
        x, y = _WEEKDAY_NUM[a], _WEEKDAY_NUM[b]
        if x <= y:
            days.update(range(x, y + 1))
        else:
            days.update(list(range(x, 7)) + list(range(0, y + 1)))
    # 单独列举：周一、周三
    for a in re.findall(r"周([一二三四五六日天])", t):
        days.add(_WEEKDAY_NUM[a])
    if "工作日" in t or "上班日" in t or "上课日" in t:
        days.update([0, 1, 2, 3, 4])
    if "周末" in t or "双休" in t:
        days.update([5, 6])
    return sorted(days) if days else list(ALL_DAYS)


# 认天数的记号：工作日 / 周末 / 周一 / 周一到周五 / 每天
_DAY_TOKEN = re.compile(
    r"(周[一二三四五六日天]\s*(?:到|至|-|~|～)\s*周?[一二三四五六日天]"
    r"|工作日|上课日|上班日|周末|双休|每天|天天"
    r"|周[一二三四五六日天])"
)


def _days_of_token(tok: str) -> list:
    """'周三' -> [2]；'周一到周五' -> [0..4]；'每天' -> 全周。"""
    t = (tok or "").strip()
    if not t:
        return []
    if t in ("每天", "天天"):
        return list(ALL_DAYS)
    if t in ("周末", "双休"):
        return [5, 6]
    if t in ("工作日", "上课日", "上班日"):
        return [0, 1, 2, 3, 4]
    m = re.match(r"周([一二三四五六日天])\s*(?:到|至|-|~|～)\s*周?([一二三四五六日天])", t)
    if m:
        x, y = _WEEKDAY_NUM[m.group(1)], _WEEKDAY_NUM[m.group(2)]
        if x <= y:
            return list(range(x, y + 1))
        return sorted(set(list(range(x, 7)) + list(range(0, y + 1))))
    d = _WEEKDAY_NUM.get(t[-1])
    return [d] if d is not None else []


def parse(text: str) -> dict:
    """把一句自然语言解析成作息表。

    天数按「就近归属」判定：每个时间段看它前面最近的一个星期记号；
    前面没有就往后看几个字（兼容「9:00-18:00 工作日」这种写法）。
    这样一句话里可以带多个不同的日子：
        周一 8:50-11:40 14:00-16:45，周二 9:00-11:40
    """
    raw = (text or "").strip()
    tokens = [(m.start(), m.end(), _days_of_token(m.group(1))) for m in _DAY_TOKEN.finditer(raw)]
    tokens = [t for t in tokens if t[2]]
    windows = []
    for m in _RANGE.finditer(raw):
        h1, m1a, m1b, h2, m2a, m2b = m.groups()
        start = _minutes(h1, m1a, m1b)
        end = _minutes(h2, m2a, m2b)
        if end <= start:
            end = end + 24 * 60  # 跨零点，如 22:00-次日7:00（用 >1440 表示跨天）
        before = [t for t in tokens if t[1] <= m.start()]
        if before:
            days = before[-1][2]
        else:
            after = [t for t in tokens if t[0] >= m.end() and t[0] - m.end() <= 6]
            days = after[0][2] if after else list(ALL_DAYS)
        windows.append({
            "days": list(days),
            "start": start,
            "end": end,
            "label": "",
        })
    if not windows:
        return {"windows": [], "note": raw}
    label = "上班" if any(k in raw for k in ("上班", "工作", "打工")) else (
        "上课" if any(k in raw for k in ("上课", "课")) else "忙")
    for w in windows:
        w["label"] = label
    return {"windows": windows, "note": raw}


def _fmt_weeks(weeks) -> str:
    """[1,2,3,9,10] -> '1-3、9-10'。"""
    ws = sorted({int(w) for w in weeks})
    runs = []
    for w in ws:
        if runs and w == runs[-1][-1] + 1:
            runs[-1].append(w)
        else:
            runs.append([w])
    return "、".join(str(r[0]) if len(r) == 1 else "%d-%d" % (r[0], r[-1]) for r in runs)


def current_week(sched: dict, when: datetime | None = None):
    """按 term_start（第 1 周周一）算当前是第几周；没配就返回 None。"""
    ts = (sched or {}).get("term_start")
    if not ts:
        return None
    try:
        d0 = datetime.strptime(str(ts), "%Y-%m-%d").date()
    except ValueError:
        return None
    when = when or datetime.now()
    return (when.date() - d0).days // 7 + 1


def week_match(win: dict, sched: dict, when: datetime | None = None) -> bool:
    """窗口带 weeks 时，只有当前周在列表里才算数（课表每周不一样就靠这个）。

    其它模块（比如 core/clock.py 的日程摘要）也要用它，所以是公开函数。
    """
    weeks = win.get("weeks")
    if not weeks:
        return True
    cur = current_week(sched, when)
    if cur is None:
        return True
    return cur in weeks


_week_match = week_match  # 兼容旧调用


def _day_label(days) -> str:
    names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    days = list(days or ALL_DAYS)
    if days == ALL_DAYS:
        return "每天"
    if days == [0, 1, 2, 3, 4]:
        return "工作日"
    if days == [5, 6]:
        return "周末"
    return "、".join(names[i] for i in days if 0 <= i < 7)


def _describe_windows(ws) -> str:
    """把一组窗口按天合并：'周一 09:20-12:00、14:30-16:05；周二 ...'"""
    byday = {}
    for w in ws:
        for d in (w.get("days") or ALL_DAYS):
            byday.setdefault(d, []).append((int(w["start"]), int(w["end"])))
    names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    parts = []
    for d in sorted(byday):
        merged = []
        for s, e in sorted(byday[d]):
            if merged and s <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], e))
            else:
                merged.append((s, e))
        parts.append(names[d] + " " + "、".join(hm(a) + "-" + hm(b) for a, b in merged))
    return "；".join(parts)


def is_busy(sched: dict, when: datetime | None = None) -> bool:
    """现在是不是处在忙的时段里。"""
    if not sched:
        return False
    when = when or datetime.now()
    now_min = when.hour * 60 + when.minute
    today = when.weekday()
    for w in sched.get("windows") or []:
        if today not in (w.get("days") or ALL_DAYS):
            continue
        if not _week_match(w, sched, when):
            continue
        start, end = int(w.get("start", 0)), int(w.get("end", 0))
        if start <= now_min < end:
            return True
        # 跨零点：昨天开始、今天还没结束
        if end > 24 * 60:
            if now_min < end - 24 * 60:
                return True
    return False


def describe(sched: dict) -> str:
    """把作息表说成人话。带 weeks 的（课表每周不一样）按周型分组。"""
    if not sched or not sched.get("windows"):
        return "还没设置作息（默认全天都算空闲）"
    groups = []
    for w in sched["windows"]:
        key = tuple(w.get("weeks") or [])
        for g in groups:
            if g[0] == key:
                g[1].append(w)
                break
        else:
            groups.append((key, [w]))
    if len(groups) == 1 and not groups[0][0]:
        return _describe_windows(groups[0][1]) + " 之外都算空闲"
    cur = current_week(sched)
    out = []
    for key, ws in groups:
        head = ("第" + _fmt_weeks(key) + "周") if key else "其他周"
        out.append(head + "：" + _describe_windows(ws))
    return (("现在第 %d 周 ｜" % cur) if cur else "") + " ｜".join(out)


def in_range(spec: str, when: datetime | None = None) -> bool:
    """判断时间是否落在 "HH:MM-HH:MM" 区间内（用于静默时段）。"""
    when = when or datetime.now()
    cur = when.hour * 60 + when.minute
    for m in _RANGE.finditer(spec or ""):
        h1, m1a, m1b, h2, m2a, m2b = m.groups()
        start = _minutes(h1, m1a, m1b)
        end = _minutes(h2, m2a, m2b)
        if start <= end:
            if start <= cur < end:
                return True
        else:  # 跨零点：00:00-08:00 这种写法其实 start<end；22:00-07:00 才算跨
            if cur >= start or cur < end:
                return True
    return False

def hm(minutes: int) -> str:
    """540 -> '09:00'。"""
    return "%02d:%02d" % ((int(minutes) // 60) % 24, int(minutes) % 60)


def free_windows(sched: dict, when: datetime | None = None,
                 day_start: int = 7 * 60, day_end: int = 23 * 60,
                 min_gap: int = 15) -> list:
    """反推「今天」的空闲时段：默认只看 07:00-23:00，短于 15 分钟的空档忽略。

    返回 [(start, end), ...]，单位是「当天第几分钟」。
    """
    when = when or datetime.now()
    today = when.weekday()
    busy = []
    for w in sched.get("windows") or []:
        if today not in (w.get("days") or ALL_DAYS):
            continue
        if not _week_match(w, sched, when):
            continue
        s, e = int(w.get("start", 0)), int(w.get("end", 0))
        if e > 24 * 60:          # 跨天的睡觉时段，今天只算到 24:00
            e = 24 * 60
        s, e = max(s, day_start), min(e, day_end)
        if s < e:
            busy.append((s, e))
    busy.sort()
    merged = []
    for s, e in busy:
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    free, cur = [], day_start
    for s, e in merged:
        if s - cur >= min_gap:
            free.append((cur, s))
        cur = max(cur, e)
    if day_end - cur >= min_gap:
        free.append((cur, day_end))
    return free


def describe_free(sched: dict, when: datetime | None = None) -> str:
    """把今天的空闲时段说成人话。"""
    when = when or datetime.now()
    free = free_windows(sched, when)
    cur = current_week(sched, when)
    head = ("第 %d 周 · " % cur) if cur else ""
    if not free:
        return head + "今天 07:00-23:00 基本没空档"
    return head + "今天空闲：" + "、".join(hm(a) + "-" + hm(b) for a, b in free)

def for_scope(scope: str, path=None) -> dict:
    """取某个会话的课表/作息。

    存在 `data/proactive.json` 的 schedules 里（按 QQ 号或群号）。这里直接读文件，
    不走 proactive 模块 —— 那边在插件层，core 反向依赖插件会绕成环。
    读不到就返回空（调用方按"不忙"处理），绝不因为它抛异常。
    """
    key = str(scope or "").split(":")[-1]
    return schedule_for_user(key, path) if key else {}
