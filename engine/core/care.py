"""事件驱动关心 —— 命中条件才说话，不像「主动冒泡」那样随机搭话。

和 `plugins/proactive.py` 的分工：
- proactive = 到了间隔就随机说一句（闲聊，暖场）
- care      = 明天有早课 / 明天降温下雨 / 倒计时快到了 / 三天没聊 才开口

为什么把判定单独放一个 core 模块、而不是塞进 plugins/proactive.py：
1. 那是**共享文件**（规范里点名不许改，别人也在改）；
2. 「随机搭话」和「有事才说」是两种策略，混一个文件里两边都调不好；
3. 判定必须是**纯函数**才能测：`decide()` 不读文件、不联网、不取当前时间，
   日程/天气/倒计时/上次聊天时间/今天已发过的规则全部从参数进来。
   （直接读 data/proactive.json 的测试会跟着用户真实课表漂 —— 今天过明天不过，
   是最难查的「偶发失败」。）
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta

from . import countdown as countdown_mod
from . import schedule

# 规则清单：(键, 名字, 说明)。控制台和「关心状态」都按这个顺序展示。
# 键同时是 data/care.json 里去重用的标识，**不要随便改名**（改了等于当天会重发）。
RULES = (
    ("early_class", "明天有早课", "今晚 22:30~23:30 提醒早点睡"),
    ("weather", "明天降温/下雨", "晚上提醒带伞、加衣"),
    ("countdown", "倒计时快到了", "提前几天提一句"),
    ("silent", "好久没聊", "超过 N 天没说话就主动关心一句"),
)
RULE_KEYS = tuple(k for k, _, _ in RULES)
TITLES = {k: t for k, t, _ in RULES}
DESCS = {k: d for k, _, d in RULES}

# 每条规则允许开口的时间窗（HH:MM）。
# 为什么要有窗：「明天有课」半夜三点说毫无意义，还会跟静默时段打架；
# 天气提醒也必须在**晚上**说（说的是明天），早上说就成了没用的事后诸葛亮。
WINDOWS = {
    "early_class": ("22:30", "23:30"),
    "weather": ("19:00", "23:30"),
    "countdown": ("08:00", "22:30"),
    "silent": ("10:00", "22:30"),
}


# --------------------------------------------------------------------------
# 纯工具
# --------------------------------------------------------------------------
def _minutes(hhmm: str) -> int:
    h, _, m = str(hhmm).partition(":")
    return int(h or 0) * 60 + int(m or 0)


def in_window(now: datetime, spec) -> bool:
    """now 是否落在 (起, 止) 这个 HH:MM 窗口里（含头不含尾）。"""
    start, end = spec
    cur = now.hour * 60 + now.minute
    return _minutes(start) <= cur < _minutes(end)


def tomorrow_first_class(sched: dict, now: datetime) -> str:
    """明天最早几点有课（"08:00"），没有就空串。

    直接用传进来的 sched（data/proactive.json 里那个人那份），
    按 core.schedule 的周次规则过滤 —— 课表每周不一样，只看星期几会算错。
    "明天"从 now 推，不读系统时间，所以测试能随便挑日子。
    """
    nxt = now + timedelta(days=1)
    windows = [
        w for w in ((sched or {}).get("windows") or [])
        if nxt.weekday() in (w.get("days") or schedule.ALL_DAYS)
        and schedule.week_match(w, sched or {}, nxt)
    ]
    if not windows:
        return ""
    return schedule.hm(min(int(w.get("start") or 0) for w in windows))


def weather_warning(weather: dict) -> dict | None:
    """明天要不要提醒带伞/加衣。

    只看「明天」的字段 —— 今天下不下雨跟「明天要不要带伞」没关系
    （weather.fetch 会给 tomorrow_text / tomorrow_max / tomorrow_min）。
    返回 {"kind": "rain"|"cold", "fact": "…"}，不用提醒就 None。
    """
    if not weather:
        return None
    text = str(weather.get("tomorrow_text") or "")
    tmax = weather.get("tomorrow_max")
    tmin = weather.get("tomorrow_min")
    today_max = weather.get("today_max")

    rng = ""
    if isinstance(tmin, (int, float)) and isinstance(tmax, (int, float)):
        rng = "（" + str(round(tmin)) + "~" + str(round(tmax)) + " 度）"

    # 雨雪雷一律当「要带伞」：带伞淋不湿，没带就是真挨淋，宁可提醒
    if any(k in text for k in ("雨", "雪", "雷", "冻")):
        return {"kind": "rain", "fact": "明天" + text + rng}
    # 降温：跟今天最高温比，掉 5 度以上才说（掉 1~2 度不值得专门发一条）
    if isinstance(tmax, (int, float)) and isinstance(today_max, (int, float)) \
            and today_max - tmax >= 5:
        return {"kind": "cold", "fact": "明天要降温 " + str(round(today_max - tmax)) + " 度" + rng}
    # 本来就很冷（最高不超过 5 度）也提一句加衣
    if isinstance(tmax, (int, float)) and tmax <= 5:
        return {"kind": "cold", "fact": "明天很冷" + rng}
    return None


def weather_text(warn: dict) -> str:
    """天气提醒的兜底文案（模型不可用时就发这句）。"""
    if warn.get("kind") == "rain":
        return warn["fact"] + "，出门记得带伞，别淋着。"
    return warn["fact"] + "，记得多穿一件。"


# 合法的日期写法：一次性倒计时是 YYYY-MM-DD，纪念日是 MM-DD 或 YYYY-MM-DD
_RE_DATE_FULL = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_RE_DATE_MD = re.compile(r"^\d{2}-\d{2}$")


def _has_valid_date(item: dict) -> bool:
    """这条倒计时的日期是不是能认出来。

    为什么必须自己校验一遍：`countdown.days_left()` 对**认不出来的日期返回 0**，
    而 0 在业务上等于「就是今天」—— 一条脏数据会被当成「今天有件大事」推给用户。
    宁可跳过它，也不能凭脏数据去打扰人。
    """
    ds = str((item or {}).get("date") or "")
    if (item or {}).get("kind") == "annual":
        return bool(_RE_DATE_MD.match(ds) or _RE_DATE_FULL.match(ds))
    return bool(_RE_DATE_FULL.match(ds))


def countdown_soon(items, today, horizon: int = 3) -> list:
    """未来 horizon 天内（含今天）要到的倒计时/纪念日，按临近排序。

    返回 [(还剩几天, item), ...]。
    """
    out = []
    for it in items or []:
        if not _has_valid_date(it):
            continue
        try:
            left = countdown_mod.days_left(it, today)
        except Exception:  # noqa: BLE001
            # 单条数据坏了不该让整轮检查挂掉
            continue
        if 0 <= left <= horizon:
            out.append((left, it))
    out.sort(key=lambda x: x[0])
    return out


def private_targets(raw: str = "", fallback=()) -> list:
    """把「发给谁」的配置解析成**只有私聊**的列表。

    为什么这么写：规范要求关心**只发私聊**（群里主动说话太吵），
    所以别人手滑写进配置的 `group:xxx` 在这里直接丢掉，而不是靠调用方自觉。

    raw 为空时用 fallback（一般是 PROACTIVE_USERS，再不行是管理员）。
    """
    parts = [p for p in re.split(r"[,，;；\s]+", str(raw or "")) if p.strip()]
    if not parts:
        parts = [str(u) for u in fallback if str(u).strip()]
    out, seen = [], set()
    for p in parts:
        p = p.strip()
        if not p or p.startswith("group:"):
            continue
        key = p if p.startswith("private:") else "private:" + p
        if key not in seen:
            seen.add(key)
            out.append(key)
    return out


# --------------------------------------------------------------------------
# 判定（纯函数）
# --------------------------------------------------------------------------
def decide(*, now: datetime, sched: dict | None = None, weather: dict | None = None,
           countdowns=(), last_chat_ts: float = 0.0, sent=(), enabled=None,
           silent_days: int = 3, countdown_days: int = 3) -> list:
    """**要不要发 + 用哪条模板**，一次算完（纯函数，无副作用）。

    参数
        now           现在（datetime，注入进来的，方便测）
        sched         这个人的作息/课表（clock.sched_for(QQ) 那份原样传进来）
        weather       天气 dict（core.weather.fetch() 的返回值，失败就给 {}）
        countdowns    这个会话的倒计时条目（core.countdown.items(scope)）
        last_chat_ts  上次聊天时间戳（0 = 从没聊过）
        sent          今天**已经发过**的规则键集合（去重就靠它）
        enabled       {规则键: 开/关}，缺的默认开
        silent_days / countdown_days   两条规则的阈值

    返回命中列表（按 RULES 顺序），每项：
        {"rule": 键, "title": 名字, "text": 兜底文案, "brief": 给模型的一句话事实}
    空列表 = 这会儿没什么好说的（这是常态，别把它当错误）。
    """
    out = []
    on = dict(enabled or {})
    already = set(sent or ())

    def open_rule(key: str) -> bool:
        # 关掉的规则、今天已经发过的规则都不再算 —— 去重放在这里，
        # 调用方不用自己记「哪条发过」，也就不可能忘记去重（规范硬性要求）。
        return bool(on.get(key, True)) and key not in already

    # 1) 明天有早课
    if open_rule("early_class") and in_window(now, WINDOWS["early_class"]):
        first = tomorrow_first_class(sched or {}, now)
        if first:
            out.append({
                "rule": "early_class",
                "title": TITLES["early_class"],
                "text": "明天 " + first + " 有课，今晚早点睡，别熬太晚。",
                "brief": "明天 " + first + " 有课（早课，要提醒早点睡）",
            })

    # 2) 明天降温/下雨
    if open_rule("weather") and in_window(now, WINDOWS["weather"]):
        warn = weather_warning(weather or {})
        if warn:
            out.append({
                "rule": "weather",
                "title": TITLES["weather"],
                "text": weather_text(warn),
                "brief": warn["fact"] + "（提醒" + ("带伞" if warn["kind"] == "rain" else "加衣") + "）",
            })

    # 3) 倒计时 3 天内
    if open_rule("countdown") and in_window(now, WINDOWS["countdown"]):
        soon = countdown_soon(countdowns, now.date(), int(countdown_days))
        if soon:
            left, item = soon[0]
            name = str(item.get("name") or "那件事")
            if left == 0:
                text = "「" + name + "」就是今天，别忘了。"
                brief = name + " 就是今天"
            else:
                text = "「" + name + "」还有 " + str(left) + " 天就到了。"
                brief = name + " 还有 " + str(left) + " 天"
            out.append({"rule": "countdown", "title": TITLES["countdown"],
                        "text": text, "brief": brief})

    # 4) 好久没聊（last_chat_ts=0 表示从没聊过，不算「好久没聊」——
    #    第一次搭话应该由主动冒泡去做，这里不抢）
    if open_rule("silent") and in_window(now, WINDOWS["silent"]) and last_chat_ts:
        days = int((now.timestamp() - float(last_chat_ts)) / 86400)
        if days >= int(silent_days):
            out.append({
                "rule": "silent",
                "title": TITLES["silent"],
                "text": "我们已经 " + str(days) + " 天没聊了，最近还好吗？",
                "brief": "距离上次聊天已经 " + str(days) + " 天（主动关心一句）",
            })

    return out
