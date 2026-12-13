"""时间与作息上下文：让机器人知道「今天几号、星期几、第几周、你有没有课」。

以前它完全不知道当前时间，所以问「明天有课吗」只能反问你今天周几。
现在把这些直接写进系统提示词。

注意：课表**每周不一样**（第 1-5 周周五没课、第 9-16 周下午有课…），
所以这里必须用 schedule.week_match 按周过滤，不能只看星期几。
"""
from datetime import datetime, timedelta

from . import config, schedule

WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
SCHEDULE_FILE = config.DATA_DIR / "proactive.json"


def sched_for(uid: str) -> dict:
    """从 data/proactive.json 读这个人的完整作息（含 term_start / weeks）。"""
    return schedule.schedule_for_user(uid, SCHEDULE_FILE)


def now_text(when: datetime | None = None) -> str:
    now = when or datetime.now()
    kind = "工作日" if now.weekday() < 5 else "周末"
    return "现在是 " + now.strftime("%Y-%m-%d %H:%M") + " " + WEEK[now.weekday()] + "（" + kind + "）"


def _windows_for(uid: str, when: datetime | None = None) -> list:
    """这个人在「那一周那一天」的忙时窗口（按周次过滤过的）。"""
    sched = sched_for(uid)
    when = when or datetime.now()
    return [w for w in (sched.get("windows") or [])
            if when.weekday() in (w.get("days") or []) and schedule.week_match(w, sched, when)]


def _hm(minutes: int) -> str:
    return "%02d:%02d" % ((int(minutes) // 60) % 24, int(minutes) % 60)


def day_text(uid: str, when: datetime, label: str) -> str:
    """某一天的忙时描述，没有就返回空串。"""
    windows = _windows_for(uid, when)
    if not windows:
        return ""
    windows.sort(key=lambda w: w.get("start") or 0)
    parts = []
    for w in windows:
        seg = _hm(w.get("start", 0)) + "-" + _hm(w.get("end", 0))
        note = w.get("note") or w.get("label") or ""
        parts.append(seg + ("（" + note + "）" if note else ""))
    return label + WEEK[when.weekday()] + "：" + "、".join(parts)


def schedule_text(uid: str, when: datetime | None = None) -> str:
    """今天/明天的安排 + 现在忙不忙（按周次算）。未配置课表时返回空串，避免误报“没有课/空闲”。"""
    sched = sched_for(uid)
    if not (sched.get("windows") or []):
        return ""
    now = when or datetime.now()
    cur = schedule.current_week(sched, now)
    head = ("第%d周 " % cur) if cur else ""
    lines = [head + (day_text(uid, now, "今天") or ("今天" + WEEK[now.weekday()] + "：没有课"))]
    busy_now = bool([w for w in _windows_for(uid, now)
                     if (w.get("start") or 0) <= now.hour * 60 + now.minute < (w.get("end") or 0)])
    lines.append("（现在" + ("在忙" if busy_now else "空闲") + "）")
    nxt = now + timedelta(days=1)
    lines.append(day_text(uid, nxt, "明天") or ("明天" + WEEK[nxt.weekday()] + "：没有课"))
    return "\n".join(lines)


def first_busy(uid: str, when: datetime) -> str:
    """那一天最早的忙时开始时间（几点有课），没有就返回空串。"""
    windows = _windows_for(uid, when)
    if not windows:
        return ""
    return _hm(min(int(w.get("start") or 0) for w in windows))


def context(uid: str) -> str:
    """拼成给系统提示词用的一段。"""
    out = ["【时间】" + now_text()]
    try:
        sched = schedule_text(uid)
        if sched:
            out.append("【日程（来自课表）】\n" + sched)
    except Exception:
        pass
    return "\n".join(out)
